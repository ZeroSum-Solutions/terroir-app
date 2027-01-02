"use client";

import Link from "next/link";
import { useRef, type ReactNode } from "react";

import type { ProducerRead } from "@/domains/pilot/producers/port";
import { readingTime } from "@/domains/setup/reading-time";
import { guarded } from "@/lib/pilot/guarded-link";
import { CARD } from "../setup/setup-api";
import { ProducerList } from "./producer-list";
import { PersonName, ROLE_WORDS } from "./producer-words";
import { useFocusHome } from "./use-focus-home";
import { useProducerList } from "./use-producer-list";

type Row = ProducerRead<"history">["rows"][number];

/** What somebody did, after their name. */
function deed({ act, about, role }: Row): ReactNode {
  const them = about === null ? "somebody" : <PersonName person={about} />;
  const as = role === null ? "" : ` as ${ROLE_WORDS[role].a}`;
  switch (act) {
    case "team_started": return <>accepted {them}{as}. That started the team</>;
    case "page_saved": return "changed the page";
    case "invited": return <>invited {them}{as}</>;
    case "invite_withdrawn": return <>took back the invitation of {them}</>;
    case "joined": return `joined${as}`;
    case "role_changed": return <>made {them} {role === null ? "something else" : ROLE_WORDS[role].a}</>;
    case "removed": return <>removed {them}</>;
    case "left": return "left the team";
    case "post_written": return "wrote a post";
    case "post_changed": return "chose fewer readers for a post";
    case "post_deleted": return "deleted a post";
    case "lesson_written": return "wrote a lesson";
    case "lesson_changed": return "changed a lesson";
    case "lesson_deleted": return "deleted a lesson";
  }
}

/**
 * The post or the lesson that a row is about, unless a row above says that it is gone. One that went since the list was read is missed on its
 * own page, and so is one that a moderator hid by itself, which no row tells. While the producer's page is hidden, its team still reads the
 * posts and nobody the lessons.
 */
function itemOf({ act, itemId }: Row, rows: Row[], pageHidden: boolean): string | null {
  if (itemId === null || rows.some((other) => other.itemId === itemId && (other.act === "post_deleted" || other.act === "lesson_deleted"))) return null;
  if (act === "post_written" || act === "post_changed") return `/pilot/feed/post?id=${itemId}`;
  return !pageHidden && (act === "lesson_written" || act === "lesson_changed") ? `/pilot/learn/lesson?id=${itemId}` : null;
}

/** Who did what for the page since this team started, newest first. A row about a post or a lesson opens it. */
export function TeamHistory({ pageId, pageHidden, accountId, check }: { pageId: string; pageHidden: boolean; accountId: string; check: string }) {
  const { rows, ...list } = useProducerList<"history">({ view: "history", id: pageId }, { accountId, check });
  const title = useRef<HTMLHeadingElement>(null);
  // A row loses its link when somebody deletes what it opens.
  const keepFocus = useFocusHome(() => title.current);
  return (
    <section aria-labelledby="team-history" onFocusCapture={keepFocus} className={CARD}>
      <h2 id="team-history" ref={title} tabIndex={-1} className="font-serif text-subheading outline-none">What was done</h2>
      <p className="mt-xs mb-md text-control text-ink-soft">What this team did for the page, and who did it. Readers don’t see this list.</p>
      <ProducerList rows={rows} list={list} rowKey={(row) => row.id} empty={<p className="text-control">Nothing yet.</p>}>
        {(row) => {
          const href = itemOf(row, rows!, pageHidden), words = (
            <>
              <span className="block text-control wrap-anywhere">{row.by.state === "moderator" ? "A moderator" : <PersonName person={row.by} />} {href === null ? deed(row) : <span className="underline underline-offset-4">{deed(row)}</span>}</span>
              <span className="block text-control text-ink-soft">{readingTime(row.at)}</span>
            </>
          );
          return href === null ? <div className="px-md py-sm">{words}</div>
            : <Link href={href} onClick={guarded(href)} className="block px-md py-sm focus-ring rounded-card hover:bg-surface-raised">{words}</Link>;
        }}
      </ProducerList>
    </section>
  );
}
