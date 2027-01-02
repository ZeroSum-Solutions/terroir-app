import type { Audience } from "@/domains/pilot/people/port";

/** The four levels for a post: how the writer chooses one, and how a reader is told. */
export const POST_AUDIENCE_WORDS: Record<Audience, { name: string; line: string; told: string }> = {
  everyone: { name: "Everyone", line: "Anyone who opens Terroir, also without an account.", told: "Shared with everyone" },
  members: { name: "Members", line: "Anyone who has joined Terroir.", told: "Shared with members" },
  followers: { name: "Followers", line: "People who follow you, and anyone who follows you later.", told: "Shared with followers" },
  only_me: { name: "Only me", line: "Nobody else sees it.", told: "Only you see this" },
};
/** A post of a page is never for its writer alone. */
export const PAGE_AUDIENCES = ["everyone", "members", "followers"] as const satisfies readonly Audience[];
/** What a level means, for the person who chooses it. The followers of a page's post are those of the page, and never of whoever writes it. */
export const audienceLine = (level: Audience, isPage: boolean) => isPage && level === "followers"
  ? "People who follow this producer, and anyone who follows it later. Your team can read it too." : POST_AUDIENCE_WORDS[level].line;
export const UNSTORABLE = "Some characters here can't be saved. Type the words again.";
/** Pasted words often hold tabs, which can't be stored. */
export const tidy = (text: string) => text.replace(/\t/g, " ").trim();
export const countOf = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
