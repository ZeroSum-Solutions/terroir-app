"use client";

import Link from "next/link";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";

/** `from` is the collection that the person came from. Somebody can have more than one, and without it they would have to choose. */
export function ToCollection({ words, from }: { words: string; from: string | null }) {
  const href = `/pilot/collection${from === null ? "" : `?tenantId=${from}`}`;
  return <Link href={href} onClick={guarded(href)} className={SECONDARY_LINK}>{words}</Link>;
}
