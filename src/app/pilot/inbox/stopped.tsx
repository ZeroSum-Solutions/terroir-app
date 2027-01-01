import Link from "next/link";
import type { MouseEvent } from "react";
import { flushSync } from "react-dom";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";

import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import type { Refused } from "./inbox-api";

/** Refusals about the person and not about one chat, with the place where they can do something about it. */
const STOPS: Partial<Record<Refused["code"], { href: string; label: string } | null>> = {
  PEOPLE_NOT_JOINED: { href: "/pilot/people/join", label: "Join" },
  PEOPLE_AGE_NEEDED: { href: "/pilot/people/me", label: "Confirm your age" },
  SETUP_ACTOR_DISABLED: null,
  not_ready: null,
};
export const stops = (refused: Pick<Refused, "code"> | null): boolean => refused !== null && Object.hasOwn(STOPS, refused.code);

/** The way out of a refusal on a page that may still be read, for beside its words. */
export function WayOn({ code }: { code: string }) {
  return code === "PEOPLE_CONSENT_NEEDED" ? <Link href="/pilot/people/me" className={`${SECONDARY_LINK} justify-self-start`}>See the member terms</Link> : null;
}

/** Another tab goes there, and this one stays as it is. */
const opensElsewhere = (event: MouseEvent) => event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/** Why this person can't use the inbox now. In a sheet, `onGo` closes that before the page is asked if it may be left: what it says then stands below. */
export function Stopped({ refused, onGo }: { refused: Refused; onGo?: () => void }) {
  const way = STOPS[refused.code];
  return (
    <section className={CARD}>
      <p data-heading tabIndex={-1} className="text-control focus-ring">{refused.words}</p>
      {way ? <Link href={way.href} onClick={(event) => { if (onGo && !opensElsewhere(event)) flushSync(onGo); guarded(way.href)(event); }} className={`mt-md ${PRIMARY_LINK}`}>{way.label}</Link> : null}
    </section>
  );
}
