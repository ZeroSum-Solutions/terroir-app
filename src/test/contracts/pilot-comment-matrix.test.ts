// Who sees a comment, once in SQL and once in the rules of the port. The rows are those that supabase/tests/0214_comments_reactions.sql
// holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { canReportComment, canSeeComment, type CommentFacts } from "@/domains/pilot/feed/port";
import { AUDIENCES } from "@/domains/pilot/people/port";
import type { SeeFacts } from "@/domains/pilot/safety/port";

type Pair = { comment?: Partial<CommentFacts>; post?: Partial<SeeFacts> };
/** Wes wrote the comment and Ana the post. */
const READERS: Record<string, Pair> = {
  writer: { comment: { own: true } }, author: { post: { own: true } }, member: {}, follower: { post: { follows: true } },
  blocked_by_author: { post: { blocked: true } }, blocked_writer: { comment: { blocked: true } },
  old_age: { post: { viewer: "not_joined" } }, not_joined: { post: { viewer: "not_joined" } }, visitor: { post: { viewer: "signed_out" } },
};
const STATES: Record<string, Pair> = {
  plain: {}, comment_hidden: { comment: { hidden: true } }, comment_deleted: { comment: { deleted: true } },
  writer_withdrawn: { comment: { withdrawn: true } }, writer_off: { comment: { withdrawn: true } }, apart: { comment: { apart: true } },
  post_hidden: { post: { hidden: true } }, post_deleted: { post: { deleted: true } }, post_withdrawn: { post: { withdrawn: true } }, post_off: { post: { withdrawn: true } },
};
/** What only a reader in a state has: the two whom the block separates, and those whose own account is off, who then have nothing as their own. */
const BOTH: Record<string, Pair> = {
  "writer, apart": { post: { blocked: true } }, "author, apart": { comment: { blocked: true } },
  "writer, writer_off": { comment: { own: false }, post: { viewer: "not_joined" } }, "author, post_off": { post: { own: false, viewer: "not_joined" } },
};

const suite = readFileSync("supabase/tests/0214_comments_reactions.sql", "utf8");
const rows = [...suite.slice(suite.indexOf("-- matrix\n"), suite.indexOf("-- end of matrix")).matchAll(/\('(\w+)','(\w+)','([yn]{4})','([yn]{4})'\)/g)].map(([, ...row]) => row);

it("has one row for each reader in each state", () => {
  const all = Object.keys(READERS).flatMap((reader) => Object.keys(STATES).map((state) => `${reader}, ${state}`));
  expect(rows.map(([reader, state]) => `${reader}, ${state}`).sort()).toEqual(all.sort());
});

it.each(rows)("%s, %s: the rules say the same as the database", (reader, state, sees, reports) => {
  const parts = [READERS[reader], STATES[state], BOTH[`${reader}, ${state}`] ?? {}];
  const comment: CommentFacts = Object.assign({ own: false, hidden: false, deleted: false, blocked: false, withdrawn: false, apart: false }, ...parts.map((part) => part.comment));
  const four = (rule: typeof canSeeComment) => AUDIENCES.map((audience) => {
    const post: SeeFacts = Object.assign({ viewer: "member", own: false, audience, hidden: false, deleted: false, blocked: false, withdrawn: false, follows: false }, ...parts.map((part) => part.post));
    return rule(comment, post) ? "y" : "n";
  }).join("");
  expect([four(canSeeComment), four(canReportComment)]).toEqual([sees, reports]);
});
