"use client";
import Link from "next/link";
import { guarded } from "@/lib/pilot/guarded-link";
import { entry } from "../bottles/entry";

const HISTORY = "/pilot/bottles";

/** The way to the history of one bottle, or without `bottleId` to all of them and to the bottles that left. It isn't there before those pages work. */
export function HistoryLink({ bottleId, about, children }: { bottleId?: string; /** Says which bottle, for whoever hears a list of these. */ about?: string; children: string }) {
  if (!entry.ready) return null;
  const href = bottleId === undefined ? HISTORY : `${HISTORY}?id=${bottleId}`;
  return <Link href={href} prefetch={false} onClick={guarded(href)} aria-label={about === undefined ? undefined : `${children}, ${about}`} className="inline-flex min-h-11 w-fit items-center text-control font-semibold underline underline-offset-4 focus-ring">{children}</Link>;
}
