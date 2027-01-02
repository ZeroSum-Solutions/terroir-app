import type { ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { INPUT, useLeaveGuardWithWords } from "../setup/setup-api";

export const STILL_HERE = "Your words are still here. Copy them or remove them, then leave.";

/** A comment that was being written when the post closed or was deleted. */
export function KeptWords({ text, onDone }: { text: string; onDone: () => void }) {
  return <WordsToCopy why="You can't comment here any more." text={text} held={useLeaveGuardWithWords(true, STILL_HERE)} onDone={onDone} />;
}

/** Words that can't be sent any more, for the person to copy. `held` is why the page can't be left now, once somebody tried. */
export function WordsToCopy({ why, text, held, onDone }: { why: string; text: string; held: ReactNode; onDone: () => void }) {
  return (
    <section aria-label="Your words" className="grid justify-items-start gap-sm">
      <label className="grid w-full gap-xs text-control">{why} Copy your words if you want to keep them.
        <textarea readOnly rows={3} dir="auto" value={text} className={`${INPUT} py-sm`} onFocus={(event) => event.target.select()} />
      </label>
      {held}
      <PressButton onClick={onDone}>Remove them</PressButton>
    </section>
  );
}
