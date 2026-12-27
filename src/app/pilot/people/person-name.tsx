import Link from "next/link";

import { FORMER_MEMBER, NAME_HIDDEN, type Person } from "@/domains/pilot/people/port";
import { guarded } from "@/lib/pilot/guarded-link";

export const nameOf = (person: Person) => person.state === "member" ? person.displayName : person.state === "hidden" ? NAME_HIDDEN : FORMER_MEMBER;

/** A person in a list. Only a member has a page to open: a hidden name and a closed profile lead nowhere. */
export function PersonName({ person, isMe = false }: { person: Person; isMe?: boolean }) {
  if (person.state !== "member") return <p className="text-ink-soft">{nameOf(person)}</p>;
  const href = `/pilot/people?id=${person.memberId}`;
  return (
    <div className="min-w-0">
      <Link href={href} onClick={guarded(href)} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 wrap-anywhere focus-ring"><span><bdi>{person.displayName}</bdi>{isMe ? " (you)" : ""}</span></Link>
      <p className="text-ink-soft wrap-anywhere">@{person.handle}</p>
    </div>
  );
}
