import { FORMER_MEMBER, NAME_HIDDEN, type Person } from "@/domains/pilot/people/port";
import type { ClaimState, ProducerCard, ProducerQuery, ProducerRead, ProducerRole } from "@/domains/pilot/producers/port";
import { readingTime } from "@/domains/setup/reading-time";

let names: Intl.DisplayNames | null = null;
/** "Priorat, Spain". Call it in the browser: a server may name a country differently. */
export function placeWords({ region, country }: Pick<ProducerCard, "region" | "country">): string {
  names ??= new Intl.DisplayNames(["en"], { type: "region" });
  const land = names.of(country) ?? country;
  return region ? `${region}, ${land}` : land;
}

/** Until the owner decides how a producer is really checked, this says that it is a test and never "verified". */
export function TeamBadge() {
  return <span className="inline-flex shrink-0 items-center rounded-pill border border-edge px-xs py-3xs text-ledger text-ink">Team (test)</span>;
}
export const producerHref = (pageId: string) => `/pilot/producers?id=${pageId}`;
export const MANAGE = "/pilot/producers/manage";
export const manageHref = (pageId: string) => `${MANAGE}?id=${pageId}`;
export const editHref = (pageId: string) => `${MANAGE}?edit=${pageId}`;
/** The moderators' lists of claims, on every page or on one. */
export type ClaimsState = Extract<ProducerQuery, { view: "claims" }>["state"];
export const claimsHref = (state: ClaimsState, pageId: string | null) => `${MANAGE}?${new URLSearchParams({ claims: state, ...(pageId === null ? {} : { of: pageId }) })}`;

/** What a review says of somebody on the team. The claim and the invitation both tell it before the person says yes. */
export const LABEL_WORDS = "Your reviews of wines that name this producer, also those you already wrote, get a label that says you work or worked there. They stop counting in the average. The label also shows while the page is hidden and after you leave the team.";
export const ROLE_WORDS: Record<ProducerRole, { a: string; does: string }> = {
  manager: { a: "a manager", does: "A manager changes the page, runs the team and posts as the page." },
  writer: { a: "a writer", does: "A writer posts as the page and answers its messages." },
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
  return text === null ? <p className="text-ink-soft">What this person wrote can’t be shown now.</p> : <p className="whitespace-pre-line wrap-anywhere">“{text}”</p>;
}
