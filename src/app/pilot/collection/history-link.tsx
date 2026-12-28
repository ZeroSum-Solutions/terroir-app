"use client";
import Link from "next/link";
import { guarded } from "@/lib/pilot/guarded-link";
import { entry } from "../bottles/entry";

/** The way to one bottle's page. It isn't there before that page works. `tenantId` is only for the way back, and `about` says which bottle, for whoever hears a list of these. */
export function HistoryLink({ bottleId, tenantId, about }: { bottleId: string; tenantId: string; about: string }) {
  if (!entry.ready) return null;
  const [words, href] = ["Where it has been", `/pilot/bottles?${new URLSearchParams({ id: bottleId, tenantId })}`];
  return <Link href={href} prefetch={false} onClick={guarded(href)} aria-label={`${words}, ${about}`} className="inline-flex min-h-11 w-fit items-center text-control font-semibold underline underline-offset-4 focus-ring">{words}</Link>;
}
