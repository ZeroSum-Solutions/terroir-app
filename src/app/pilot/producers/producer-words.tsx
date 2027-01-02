import { WrittenText } from "@/components/terroir-ui/written-text";
import { FORMER_MEMBER, NAME_HIDDEN, type Person } from "@/domains/pilot/people/port";
import type { ClaimState, ProducerCard, ProducerQuery, ProducerRead, ProducerRole } from "@/domains/pilot/producers/port";
import { readingTime } from "@/domains/setup/reading-time";

let names: Intl.DisplayNames | null = null;
/** "Spain" for "ES". Call it in the browser: a server may name a country differently. */
export function countryName(country: string): string {
  names ??= new Intl.DisplayNames(["en"], { type: "region" });
  return names.of(country) ?? country;
}

/** "Priorat, Spain". Call it in the browser: a server may name a country differently. */
export function placeWords({ region, country }: Pick<ProducerCard, "region" | "country">): string {
  const land = countryName(country);
  return region ? `${region}, ${land}` : land;
}

/** Until the owner decides how a producer is really checked, this says that it is a test and never "verified". */
export function TeamBadge() {
  return <span className="inline-flex shrink-0 items-center rounded-pill border border-edge px-xs py-3xs text-ledger text-ink">Team (test)</span>;
}
export const producerHref = (pageId: string) => `/pilot/producers?id=${pageId}`;
/** Where somebody writes to the team of a page. It leads on to the chat when there is one. */
export const writeHref = (pageId: string) => `/pilot/inbox/chat?page=${pageId}`;
export const MANAGE = "/pilot/producers/manage";
export const manageHref = (pageId: string) => `${MANAGE}?id=${pageId}`;
export const editHref = (pageId: string) => `${MANAGE}?edit=${pageId}`;
/** What people wrote to the page, for its team. */
export const chatsHref = (pageId: string) => `/pilot/inbox?page=${pageId}`;
/** The moderators' lists of claims, on every page or on one. */
export type ClaimsState = Extract<ProducerQuery, { view: "claims" }>["state"];
export const claimsHref = (state: ClaimsState, pageId: string | null) => `${MANAGE}?${new URLSearchParams({ claims: state, ...(pageId === null ? {} : { of: pageId }) })}`;

export const ROLE_WORDS: Record<ProducerRole, { a: string; does: string }> = {
  manager: { a: "a manager", does: "A manager changes the page and runs the team." },
  writer: { a: "a writer", does: "A writer posts, answers messages and writes lessons for the page, and sees the team and what was done. Only a manager changes the page and the team." },
};
export const CLAIM_WORDS: Record<ClaimState, string> = {
  waiting: "Waiting for a moderator.",
  accepted: "Accepted. It started the team that runs the page now.",
  declined: "A moderator said no. You can claim the page again.",
  closed: "Closed, because somebody else’s claim was accepted.",
  withdrawn: "You took it back.",
  ended: "Accepted. The team that it started has ended.",
  taken_away: "A moderator found that this claim was false.",
};
/** A time inside a sentence: "today, 6:42 PM" or "Mar 4, 6:42 PM". */
export const when = (at: string) => readingTime(at).replace(/^(Today|Yesterday),/, (word) => word.toLowerCase());

export function PersonName({ person }: { person: Person }) {
  if (person.state !== "member") return <span className="text-ink-soft">{person.state === "hidden" ? NAME_HIDDEN : FORMER_MEMBER}</span>;
  return <span className="wrap-anywhere"><bdi className="font-semibold">{person.displayName}</bdi> <span className="text-ink-soft">@{person.handle}</span></span>;
}

export type ClaimRow = ProducerRead<"claims">["rows"][number];
/** What somebody wrote for the moderators with a claim. */
export function Statement({ text }: { text: string | null }) {
  return text === null ? <p className="text-ink-soft">What this person wrote can’t be shown now.</p> : <WrittenText text={`“${text}”`} className="whitespace-pre-line wrap-anywhere" />;
}
