"use client";
import Link from "next/link";
import { guarded } from "@/lib/pilot/guarded-link";
import { bottlesAddress } from "../bottles/bottles-address";
import { entry } from "../bottles/entry";

const LINK = "inline-flex min-h-11 w-fit items-center text-control font-semibold underline underline-offset-4 focus-ring";

/** The way to one bottle's page. It isn't there before that page works. `tenantId` is only for the way back, and `about` says which bottle, for whoever hears a list of these. */
export function HistoryLink({ bottleId, tenantId, about }: { bottleId: string; tenantId: string; about: string }) {
  if (!entry.ready) return null;
  const [words, href] = ["Where it has been", bottlesAddress(tenantId, bottleId)];
  return <Link href={href} prefetch={false} onClick={guarded(href)} aria-label={`${words}, ${about}`} className={LINK}>{words}</Link>;
}

/** The way to the bottles that are no longer in any list here. A person can have taken out their only one, so it doesn't wait for a bottle. */
export function GoneLink({ tenantId }: { tenantId: string }) {
  const href = bottlesAddress(tenantId);
  return entry.ready ? <Link href={href} prefetch={false} onClick={guarded(href)} className={LINK}>Bottles that left</Link> : null;
}
