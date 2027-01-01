"use client";

import Link from "next/link";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";

import { bottlesAddress } from "./bottles-address";

/** To the bottles that left, for somebody who is on one of them. */
export function ToGone({ from }: { from: string | null }) {
  const href = bottlesAddress(from);
  return <Link href={href} prefetch={false} onClick={guarded(href)} className={SECONDARY_LINK}>All bottles that left</Link>;
}

/** `from` is the collection that the person came from. Somebody can have more than one, and without it they would have to choose. */
export function ToCollection({ words, from }: { words: string; from: string | null }) {
  const href = `/pilot/collection${from === null ? "" : `?tenantId=${from}`}`;
  return <Link href={href} onClick={guarded(href)} className={SECONDARY_LINK}>{words}</Link>;
}
