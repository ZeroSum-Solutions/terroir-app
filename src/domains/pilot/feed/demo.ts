import type { DemoStep } from "@/lib/pilot/demo";
import { feedReceiptSchema, type FeedCommand } from "./port";

type Said = Extract<FeedCommand, { kind: "create_post" }>["audience"];
const post = (text: string, audience: Said): DemoStep<FeedCommand>["command"] => () => ({ kind: "create_post", asPage: null, audience, text, wines: [], photos: null });

/** What a comment goes below: a post, and perhaps a comment on it. */
const comment = (below: `feed/${string}`, text: string): DemoStep<FeedCommand>["command"] => ({ answerTo }) => {
  const answer = feedReceiptSchema.parse(answerTo(below));
  if (!("postId" in answer)) throw new Error(`${below} is no post and no comment`);
  return { kind: "add_comment", postId: answer.postId, replyTo: "commentId" in answer ? answer.commentId : null, text };
};

/** No step names a wine on a post: the route refuses that until its migration is there. */
export const demo: DemoStep<FeedCommand>[] = [
  { name: "mira_first_bottle", by: "mira", command: post("Opened the first Hill Red from Tolland Hill, the one to try before the case. Closed at first, and lovely after a while in the glass. Twelve to go.", "everyone") },
  { name: "joss_asks", by: "joss", command: comment("feed/mira_first_bottle", "Did you decant it, or just leave it open?") },
  { name: "mira_answers", by: "mira", command: comment("feed/joss_asks", "Just left it in the glass, and came back to it.") },
  { name: "ines_pruning", by: "ines", command: post("We start pruning next week. Short days, cold hands, and the best view of the year.", "members") },
  { name: "otto_says", by: "otto", command: comment("feed/ines_pruning", "Good luck with the cold.") },
  { name: "joss_to_followers", by: "joss", command: post("Looking for a white to go with a fish pie on Friday. Ideas?", "followers") },
  { name: "mira_suggests", by: "mira", command: comment("feed/joss_to_followers", "A Riesling, perhaps? I have one open.") },
];
