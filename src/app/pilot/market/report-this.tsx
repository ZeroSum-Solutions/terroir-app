"use client";

import { useContext, useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { ReportButton, type ReportButtonProps, type UnsentReport } from "../safety/report-button";
import { Moved } from "../safety/settled-press";
import { useFocusAt } from "./focus";
import { LeftOver, useClearings, useSaidWhenGone, useUnsent } from "./held-words";
import { BesideLink, RISK_NOTICE } from "./market-parts";

/** Reports that somebody begins on something in the market, and what becomes of their words when that goes. */

/** What stands above the words of a report. Whether the last of them were in the one that may have been sent, nobody knows. */
const saysOf = ({ isUnsure }: UnsentReport) => (isUnsure ? "We don’t know if your report was sent. This is in it now:" : "Your report wasn’t sent:");

/** Reports an item. What was typed in it goes too when the person drops what they typed. */
export function ReportThis(props: ReportButtonProps) {
  const box = useRef<HTMLDivElement>(null), clearings = useClearings(), moved = useContext(Moved);
  const [drops, setDrops] = useState(0);
  useEffect(() => { if (drops > 0) box.current?.querySelector("button")?.focus({ preventScroll: true }); }, [drops]);
  // Another key is another button, without words.
  return <div ref={box} className="grid justify-items-start gap-xs"><Report key={`${clearings} ${drops}`} {...props} onDrop={() => { moved(); setDrops(drops + 1); }} /></div>;
}

function Report({ onUnsent, onDrop, ...props }: ReportButtonProps & { onDrop: () => void }) {
  const [unsent, setUnsent] = useState<UnsentReport | null>(null);
  const wasSent = useSaidWhenGone("We have your report. A moderator will look at it.");
  const held = useUnsent({ words: unsent?.words ?? null, says: unsent ? saysOf(unsent) : undefined, isUnsure: unsent?.isUnsure, leave: "Send your report, or drop what you typed in it, before you leave this page." });
  return (
    <>
      <div className="-ml-sm">
        <ReportButton
          {...props}
          onUnsent={(now) => {
            // Somebody who empties the field after a lost answer gives this too. Out of sight nobody can, so then a moderator has a report: this
            // one, or the earlier one that the sheet named when it was closed.
            wasSent(now === null && unsent?.isUnsure === true);
            setUnsent(now);
            onUnsent?.(now);
          }}
        />
      </div>
      {unsent ? (
        <>
          <p className="text-control">{unsent.isUnsure ? "We don’t know if your report was sent." : "Your report isn’t sent."} What you typed is still in it.</p>
          {held}
          <PressButton onClick={onDrop}>Drop what I typed</PressButton>
        </>
      ) : null}
    </>
  );
}

/** What somebody typed in a report on a question that went from the page. It stays, and holds the page, until they drop it. */
export function LeftReport({ unsent, onDrop }: { unsent: UnsentReport; onDrop: () => void }) {
  const said = useRef<HTMLParagraphElement>(null);
  useFocusAt(said, 1);
  return (
    <div className="grid justify-items-start gap-sm">
      <p ref={said} role="alert" tabIndex={-1} className={`${RISK_NOTICE} focus-ring`}>The question that you began to report went from this page.</p>
      <LeftOver says={saysOf(unsent)} words={unsent.words} isUnsure={unsent.isUnsure} onDrop={onDrop} />
      {unsent.isUnsure ? <BesideLink href="/pilot/safety">See your reports</BesideLink> : null}
    </div>
  );
}
