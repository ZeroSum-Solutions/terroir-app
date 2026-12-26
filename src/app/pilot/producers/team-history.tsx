"use client";

import type { ReactNode } from "react";

import type { ProducerRead } from "@/domains/pilot/producers/port";
import { readingTime } from "@/domains/setup/reading-time";
import { CARD } from "../setup/setup-api";
import { ProducerList } from "./producer-list";
import { PersonName, ROLE_WORDS } from "./producer-words";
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
    case "post_changed": return "changed a post";
    case "post_deleted": return "deleted a post";
    case "lesson_written": return "wrote a lesson";
    case "lesson_changed": return "changed a lesson";
    case "lesson_deleted": return "deleted a lesson";
  }
}

/** Who did what for the page since this team started, newest first. */
export function TeamHistory({ pageId, accountId, check }: { pageId: string; accountId: string; check: string }) {
  const { rows, ...list } = useProducerList<"history">({ view: "history", id: pageId }, { accountId, check });
  return (
    <section aria-labelledby="team-history" className={CARD}>
      <h2 id="team-history" className="font-serif text-subheading">What was done</h2>
      <p className="mt-xs mb-md text-control text-ink-soft">What this team did for the page, and who did it. Answers to messages aren’t listed. Readers don’t see this list.</p>
      <ProducerList rows={rows} list={list} rowKey={(row) => row.id} empty={<p className="text-control">Nothing yet.</p>}>
        {(row) => (
          <div className="px-md py-sm">
            <p className="text-control wrap-anywhere">{row.by.state === "moderator" ? "A moderator" : <PersonName person={row.by} />} {deed(row)}</p>
            <p className="text-control text-ink-soft">{readingTime(row.at)}</p>
          </div>
        )}
      </ProducerList>
    </section>
  );
}
