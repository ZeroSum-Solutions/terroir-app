"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { ClubCard } from "@/domains/pilot/clubs/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { photoSource } from "../media/photo";
import { ClubsProblem } from "./clubs-reader";
import { aboutCard, clubHref } from "./clubs-words";
import { useMayGoOn } from "./last-press";
import type { ReadProblem } from "./use-clubs-read";

/** What `useClubsRead` answers for a list. */
export type Paged<Row> = { value: { rows: readonly Row[]; next: string | null } | null; problem: ReadProblem | null; busy: boolean; read: (more?: "more") => Promise<void> };

/** The rows of a list and the way to more of them. A keyboard or a screen reader goes on at the first row that a press brought. */
export function ClubList<Row>({ list: { value, problem, busy, read }, keyOf, more, children }: {
  list: Paged<Row>; keyOf: (row: Row) => string; /** The words of the button. */ more: string; children: (row: Row) => ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null), button = useRef<HTMLButtonElement>(null), had = useRef<number | null>(null), mayGoOn = useMayGoOn();
  const count = value?.rows.length ?? 0;
  useEffect(() => {
    if (had.current === null || busy) return;
    // Without a new row the button is back: the whole list was read again meanwhile.
    const first = (list.current?.children[had.current] as HTMLElement | undefined) ?? button.current;
    had.current = null;
    // Somebody may have gone on elsewhere while it was read.
    if (mayGoOn(first, button.current)) first?.focus({ preventScroll: true });
  }, [busy, count, mayGoOn]);
  if (value === null || count === 0) return null;
  const readMore = () => { had.current = count; void read("more"); };
  return (
    <div className="mt-sm grid justify-items-start gap-sm">
      <ul ref={list} className="w-full">
        {value.rows.map((row) => <li key={keyOf(row)} tabIndex={-1} className="border-t border-rule py-xs text-control first:border-t-0 focus-ring">{children(row)}</li>)}
      </ul>
      {problem?.ofMore ? <ClubsProblem problem={problem} onRetry={readMore} pressed /> : value.next ? <PressButton ref={button} busy={busy} onClick={readMore}>{more}</PressButton> : null}
    </div>
  );
}

/** One club as a link to its page. */
export function ClubLink({ club, note }: { club: ClubCard; note?: string }) {
  const href = clubHref(club.clubId);
  return (
    <Link href={href} onClick={guarded(href)} className="flex min-h-14 items-center gap-md rounded-md py-xs focus-ring">
      {club.photo ? (
        <Image unoptimized src={photoSource(club.photo.mediaId)} alt="" width={56} height={56} referrerPolicy="no-referrer" className="size-14 shrink-0 rounded-md bg-surface-sunken object-cover" />
      ) : null}
      <span className="min-w-0">
        {/* The block runs as our words do, so a name in another script starts at the same edge. */}
        <span className="block text-body-lg font-semibold wrap-anywhere"><bdi>{club.name}</bdi></span>
        <span className="block text-ink-soft wrap-anywhere">{aboutCard(club)}</span>
        {note ? <span className="block font-medium">{note}</span> : null}
      </span>
    </Link>
  );
}
