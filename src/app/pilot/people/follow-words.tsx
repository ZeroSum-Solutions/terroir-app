import type { ReactNode } from "react";

import { NAME_HIDDEN } from "@/domains/pilot/people/port";
import { readingTime } from "@/domains/setup/reading-time";
import type { FollowView } from "./people-api";
import { nameOf } from "./person-name";
import type { FollowItem } from "./use-follow-list";

export type FollowAct = "accept" | "refuse" | "remove_follower" | "unfollow";
type Says = (who: ReactNode) => ReactNode;

/** Each list with what it means and what an empty one says. */
export const VIEWS: Record<FollowView, { label: string; about: string; empty: string }> = {
  requests: { label: "Requests", about: "A yes lets them see what you share with your followers.", empty: "Nobody is waiting for your answer." },
  followers: { label: "Followers", about: "They see what you share with your followers.", empty: "Nobody follows you yet." },
  following: { label: "Following", about: "You see what they share with their followers.", empty: "You don't follow anyone yet." },
};
export const WITHDRAWN = "You took back your agreement to the member terms, so nobody sees what you shared until you agree again.";

/** Said once the server has answered. */
export const DONE: Record<FollowAct, Says> = {
  accept: (who) => <>{who} follows you now.</>, refuse: (who) => <>You said no to {who}.</>,
  remove_follower: (who) => <>{who} doesn&apos;t follow you any more.</>, unfollow: (who) => <>You don&apos;t follow {who} any more.</>,
};
/** For a row that is gone when nobody knows which answer took it: another device may have given one too. */
export const OVER: Record<FollowView, Says> = {
  requests: (who) => <>{who} isn&apos;t waiting for an answer any more. Followers shows whether they follow you now.</>,
  followers: DONE.remove_follower, following: DONE.unfollow,
};
/** For a row that is over when the person is in that list again, with another date. Goes before `AGAIN`. */
export const PAST: Record<FollowView, Says> = {
  requests: (who) => <>The earlier request of {who} is over.</>,
  followers: (who) => <>{who} had stopped following you.</>, following: (who) => <>You had stopped following {who}.</>,
};
/** For an answer that the server had stored before: what was pressed just now did nothing. */
export const BEFORE: Says = (who) => <>What you sent before about {who} was saved.</>;
/** Behind any of these, when the person is in that list again. */
export const AGAIN: Record<FollowView, string> = {
  requests: " They asked again after that.", followers: " They follow you again now.", following: " You follow them again now.",
};
/** For a send without an answer. `there`: its list was read since then and still had the person. `here`: that list is open. */
export function unsure(who: ReactNode, view: FollowView, there: boolean, here: boolean): ReactNode {
  const { label } = VIEWS[view];
  if (there) return <>We didn&apos;t get an answer about {who}, and nothing has changed in {label} so far. Try again.</>;
  return <>We didn&apos;t get an answer about {who}, so we don&apos;t know if it was saved. {here ? "Check the connection and send it again." : `Open ${label} to check.`} Nothing is saved twice.</>;
}

export const when = (since: string) => readingTime(since).replace(/^(Today|Yesterday),/u, (word) => word.toLowerCase());
/** Two people may have the same name, so the handle goes with it. A hidden name has only its date. */
export const calledIn = ({ person, since }: FollowItem) => person.state === "member" ? `${person.displayName} (@${person.handle})` : `${nameOf(person)} (${when(since)})`;
/** The same inside a sentence. The name keeps its own direction, and doesn't turn the words around it. */
export function Who({ item: { person, since } }: { item: FollowItem }) {
  return person.state === "member" ? <><bdi className="font-medium">{person.displayName}</bdi> (@{person.handle})</> : <>{NAME_HIDDEN} ({when(since)})</>;
}
