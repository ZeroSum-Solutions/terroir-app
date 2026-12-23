import { useEffect, useRef } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { useOwnedLink } from "./owned-link";

/** Says why the page still shows what it did, and how to get on. */
export function LinkNotice({ link, held }: { link: ReturnType<typeof useOwnedLink>; held: number }) {
  const words = useRef<HTMLParagraphElement>(null);
  // The button that was pressed may be far below, so a refused send brings the person here.
  useEffect(() => { if (link.refused > 0) words.current?.focus(); }, [link.refused]);
  if (link.notice === null) return null;
  if (link.notice === "unfinished") return <p role="status" className="mb-md text-control text-ink-soft">This page has something unfinished. Save or clear it, then choose again.</p>;
  if (link.notice === "added") return <p role="status" className="mb-md text-control text-ink-soft">Your new venue is in the Venue list. Save or clear anything unfinished here, then choose it.</p>;
  if (link.notice === "leaving") return <p ref={words} tabIndex={-1} role="status" className="mb-md text-control text-risk-ink focus-ring">Another page is opening, so nothing was sent.</p>;
  return (
    <div className="mb-md grid gap-sm">
      <p ref={words} tabIndex={-1} role="status" className="text-control text-risk-ink focus-ring">{held > 0
        ? "The address changed while something here was unfinished. Nothing is sent until you choose. To save it, stay here first. To open the other one, clear it first."
        : "The address names another place than this page. Nothing is sent until you choose."}</p>
      <div className="flex flex-wrap gap-sm">
        <PressButton onClick={link.stay}>Stay here</PressButton>
        <PressButton onClick={link.follow}>Open the other one</PressButton>
      </div>
    </div>
  );
}
