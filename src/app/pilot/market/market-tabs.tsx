"use client";

import Link from "next/link";

import { guarded } from "@/lib/pilot/guarded-link";

import { ASKED } from "./enquiry-parts";
import { MARKET } from "./market-parts";

const TABS = { all: { href: MARKET, words: "All" }, mine: { href: `${MARKET}?show=mine`, words: "Your listings" }, asked: { href: ASKED, words: "Your questions" } } as const;

/** The parts of Market, above each of them. `current` is null on a page that is none of them. */
export function MarketTabs({ current }: { current: keyof typeof TABS | null }) {
  return (
    <nav aria-label="Market" className="mb-lg flex flex-wrap gap-xs">
      {Object.entries(TABS).map(([key, { href, words }]) => (
        <Link
          key={key} href={href} onClick={guarded(href)} aria-current={key === current ? "page" : undefined}
          className="inline-flex min-h-11 items-center rounded-pill bg-surface px-md text-control font-semibold focus-ring aria-[current=page]:bg-surface-inverse aria-[current=page]:text-on-inverse"
        >
          {words}
        </Link>
      ))}
    </nav>
  );
}
