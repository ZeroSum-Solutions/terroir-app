import { AUDIENCES, type Audience } from "@/domains/pilot/people/port";
import { canReport, canSee, type SeeFacts } from "@/domains/pilot/safety/port";

/**
 * The feed's own rules as plain functions. The database applies the same ones. For a post alone, `can_see` is Safety's
 * `canSee`. An account that is turned off counts as `withdrawn` while its profile is open. A closed profile doesn't: what
 * belonged to it is deleted and its follows end, and it closes nothing else. Consent that was withdrawn before still counts after it.
 */

/** What Safety asks about a comment itself. It has no audience of its own: the post decides that. */
export type CommentFacts = Pick<SeeFacts, "own" | "hidden" | "deleted" | "blocked" | "withdrawn"> & {
  /**
   * Who wrote the comment and the post's author have a block between them, from either side. False below what readers see only
   * under a page's name: it would tell who wrote that.
   */
  apart: boolean;
};

const alone = ({ own, hidden, deleted, blocked, withdrawn }: CommentFacts, { viewer }: SeeFacts): SeeFacts =>
  ({ own, hidden, deleted, blocked, withdrawn, viewer, audience: "everyone", follows: false });

/**
 * `can_see` for a comment: the reader passes both. `post` holds the facts between the same reader and the post. A block with
 * the post's author closes everything below the post, the reader's own words too. It also closes what one of the two wrote
 * below the other's post to every reader: nobody can leave words there that everyone reads but the post's author. A deleted
 * post closes nothing: it keeps its audience, so the talk below it goes on making sense to those who could read it.
 */
export function canSeeComment(comment: CommentFacts, post: SeeFacts): boolean {
  return !comment.apart && canSee(alone(comment, post)) && canSee({ ...post, deleted: false });
}

/** As for any item, a report looks past a missing follow, a withdrawn consent and a block, whichever two of the three it stands between. */
export function canReportComment(comment: CommentFacts, post: SeeFacts): boolean {
  return canReport(alone(comment, post)) && canSee({ ...post, deleted: false, blocked: false, withdrawn: false, follows: true });
}

/** Each audience is a part of the one before it, so a change of audience only ever adds readers or only takes some away. */
export function audienceChange(from: Audience, to: Audience): "same" | "narrower" | "wider" {
  const step = AUDIENCES.indexOf(to) - AUDIENCES.indexOf(from);
  return step === 0 ? "same" : step > 0 ? "narrower" : "wider";
}
