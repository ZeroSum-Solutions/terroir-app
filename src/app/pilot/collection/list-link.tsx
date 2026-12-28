"use client";

import Link from "next/link";

import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { guarded } from "@/lib/pilot/guarded-link";

import { entry } from "../market/entry";

/**
 * To the page in Market that lists one sealed bottle. There is no check here for whose bottle it is: this page only ever holds the
 * member's own collection (`resolvePersonalScope`), and Market asks the database again whatever the address says.
 */
export function ListLink({ bottle, about }: { bottle: Pick<CollectionWorkspace["bottles"][number], "id" | "status">; about: string }) {
  if (!entry.ready || bottle.status !== "sealed") return null;
  const [words, href] = ["List this bottle", `${entry.path}?${new URLSearchParams({ bottle: bottle.id })}`];
  return <Link href={href} prefetch={false} onClick={guarded(href)} aria-label={`${words}, ${about}`} className="inline-flex min-h-11 w-fit items-center text-control font-semibold underline underline-offset-4 focus-ring">{words}</Link>;
}
