"use client";

import Link from "next/link";
import { useState } from "react";

import { guarded } from "@/lib/pilot/guarded-link";
import { producerHref } from "../producers/producer-words";
import { readFollowedPages } from "./feed-api";
import { ListPart } from "./list-part";

const TITLE = "Producers you follow", FIRST = 10;

/** The producers that the reader follows, each with the way to its page, where a follow ends. Nobody else gets this list. It is closed at first, so that the posts below it stay where they are. */
export function FollowedPages({ accountId }: { accountId: string }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <details onToggle={(event) => setIsOpen(event.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer py-2.5 text-control font-medium focus-ring">{TITLE}</summary>
      {isOpen ? (
        <ListPart title={TITLE} hidesTitle more="Show more producers" empty="You don't follow any producers." read={readFollowedPages} accountId={accountId} idOf={({ pageId }) => pageId} first={FIRST} isAlwaysThere>
          {({ pageId, name }) => <Link href={producerHref(pageId)} onClick={guarded(producerHref(pageId))} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 wrap-anywhere focus-ring"><bdi>{name}</bdi></Link>}
        </ListPart>
      ) : null}
    </details>
  );
}
