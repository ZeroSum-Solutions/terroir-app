"use client";

import Link from "next/link";

import type { Person } from "@/domains/pilot/people/port";
import { guarded } from "@/lib/pilot/guarded-link";

/** A person's name as a link to their page. */
export function PersonName({ person }: { person: Person }) {
  if (person.state !== "member") return <p className="flex min-h-11 items-center text-control text-ink-soft">{person.state === "hidden" ? "Name hidden" : "Former member"}</p>;
  const href = `/pilot/people?id=${person.memberId}`;
  return (
    <Link href={href} onClick={guarded(href)} className="flex min-h-11 flex-wrap items-center gap-x-xs text-control focus-ring">
      {/* The outer part runs as our words do, so a long name in another script starts at the same edge. */}
      <span className="font-medium wrap-anywhere"><bdi>{person.displayName}</bdi></span> <span className="text-ink-soft">@{person.handle}</span>
    </Link>
  );
}
