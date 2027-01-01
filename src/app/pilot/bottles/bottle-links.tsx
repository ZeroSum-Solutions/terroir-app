"use client";

import Link from "next/link";

import type { OwnBottle } from "@/domains/pilot/bottles/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { entry as storage } from "../storage/entry";
import { wineAddress } from "../wines/wines-api";

/**
 * From one bottle to the page of its wine, when the owner linked one, and to its slot, which is lit there. `from` is the collection
 * that the person came from: somebody can have more than one, and without it Storage may have to ask.
 */
export function BottleLinks({ bottle: { bottleId, page, slot }, from }: { bottle: Pick<OwnBottle, "bottleId" | "page" | "slot">; from: string | null }) {
  const ways = [
    ...(slot ? [["Show its slot", `${storage.path}/unit?${new URLSearchParams({ ...(from !== null && { tenantId: from }), id: slot.unitId, bottle: bottleId })}`]] : []),
    ...(page ? [["Open the wine’s page", wineAddress(page)]] : []),
  ];
  if (ways.length === 0) return null;
  return (
    <p className="flex flex-wrap gap-x-md">
      {ways.map(([words, href]) => (
        <Link key={words} href={href} prefetch={false} onClick={guarded(href)} className="inline-flex min-h-11 items-center text-control font-semibold underline underline-offset-4 focus-ring">{words}</Link>
      ))}
    </p>
  );
}
