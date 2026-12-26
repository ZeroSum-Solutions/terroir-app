import Link from "next/link";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import type { Refused } from "./producers-api";

type Way = [href: string, words: string];
/** The refusals that a person can end themselves, and where. */
const WAYS: Partial<Record<Refused["code"], Way>> = {
  PEOPLE_NOT_JOINED: ["/pilot/people/join", "Join Terroir"],
  PEOPLE_AGE_NEEDED: ["/pilot/people/me", "Open your profile"],
  PEOPLE_CONSENT_NEEDED: ["/pilot/people/me", "Open your profile"],
};

/** Stands under a refusal: the link to the place where the person can end it, or else to `back`. */
export function WayOn({ code, back }: { code: Refused["code"]; back?: Way }) {
  const way = WAYS[code] ?? back;
  return way ? <Link href={way[0]} onClick={guarded(way[0])} className={SECONDARY_LINK}>{way[1]}</Link> : null;
}
