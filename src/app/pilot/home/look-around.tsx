"use client";

import Link from "next/link";
import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";
import { AGE_RULE } from "@/lib/pilot/age-contract";
import { guarded } from "@/lib/pilot/guarded-link";
import { publicEntries } from "../shell/consumer-tabs";
import { LANE_ENTRIES } from "../shell/lane-entries";
import { JOIN } from "./home-destination";
import { LIST } from "./workspace-home";

/** Smaller than the rows of the workspace home: here signing in is the next move, and the bottom tabs hold the same places. */
const PLACE = "flex min-h-14 w-full items-center py-sm font-serif text-subheading font-bold text-ink transition-transform motion-safe:hover:translate-x-2 focus-ring";

/** Someone can make an account of their own once the People lane says that its pages work. */
export const joiningIsOpen = () => LANE_ENTRIES.people.ready;

/**
 * Under the sign-in form, for someone without an account: joining, and the places that need none. The age page sends a
 * visitor here when they had no page to go back to. It shows only what works, so nothing until a lane turns itself on.
 * An account that someone made themselves can never be given access to a restaurant, so the words send staff elsewhere.
 */
export function LookAround() {
  const places = publicEntries();
  return (
    <>
      {joiningIsOpen() ? (
        <section aria-labelledby="home-join" className="mt-2xl">
          <h2 id="home-join" className="font-serif text-heading-sm text-ink">New to Terroir?</h2>
          <p className="mt-xs text-control text-ink-soft">Anyone who is {AGE_RULE.minimumAge} or older can join and keep a cellar of their own. For work, use the account your restaurant gives you.</p>
          <Link href={JOIN} onClick={guarded(JOIN)} className={cn(SECONDARY_LINK, "mt-md")}>Join Terroir</Link>
        </section>
      ) : null}
      {places.length > 0 ? (
        <section aria-labelledby="home-look" className="mt-2xl">
          <h2 id="home-look" className="font-serif text-heading-sm text-ink">Look around without an account</h2>
          <p className="mt-xs text-control text-ink-soft">These pages are for people {AGE_RULE.minimumAge} or older.</p>
          <ul className={`mt-md ${LIST}`}>{places.map(({ href, label }) => <li key={href}><Link href={href} onClick={guarded(href)} className={PLACE}>{label}</Link></li>)}</ul>
        </section>
      ) : null}
    </>
  );
}
