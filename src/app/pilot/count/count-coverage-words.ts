import { compareCountPlan, type CountPlan } from "@/domains/custody/count-plan";
import { isDeviceFull } from "@/domains/custody/count-storage-room";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { plural } from "../service/service-words";

const NOT_ALL = "so this isn’t a count of the whole venue.";
/**
 * What the plan covers, in sentences. "Everything" is said only when current stock was compared with the plan, no line
 * is left out, the stock on screen is the latest that was read, and a check found no bottles at a place this page can't show.
 */
export function coverageWords(plan: CountPlan, data: StockWorkspace, skipped: number, stockCurrent: boolean): { changed: boolean; words: string } {
  const { added, removed } = compareCountPlan(plan, data), aside = plan.slices.filter(slice => slice.status === "retired" || slice.status === "rejected").length;
  const unlisted = data.unlistedBottles ?? null, words: string[] = [];
  if (skipped) words.push(`${plural(skipped, "line")} can’t be counted here and ${skipped === 1 ? "stays" : "stay"} uncounted, ${NOT_ALL}`);
  if (aside) words.push(`${plural(aside, "part")} ${aside === 1 ? "was" : "were"} set aside and ${aside === 1 ? "stays" : "stay"} uncounted, ${NOT_ALL}`);
  if (added) words.push(`Stock now has ${plural(added, "line")} this plan doesn’t count, ${NOT_ALL}`);
  if (removed) words.push(`${plural(removed, "line")} still to count ${removed === 1 ? "has" : "have"} changed since the plan was made and can’t be counted from it.`);
  if (unlisted) words.push(`Terroir also has ${plural(unlisted, "bottle")} at a place this page can’t show, for example one that was switched off, ${NOT_ALL}`);
  else if (!stockCurrent && !words.length) words.push("The stock on this page isn’t the latest, so whether this covers every bottle isn’t known right now.");
  else if (unlisted === null && !words.length) words.push("This covers every open and sealed bottle shown for this venue. Whether there are more at places this page can’t show couldn’t be checked.");
  return { changed: added + removed > 0, words: words.join(" ") || "This covers every open and sealed bottle Terroir has on record here." };
}
/** Why something about the count wasn't saved. `unsaved` is what this browser has no room for, and `then` what that means. */
export function saveProblem(error: unknown, unsaved: string, then: string, otherwise: string): string {
  return isDeviceFull(error) ? `This browser has no room left to save ${unsaved}${then}` : otherwise;
}
/** Why the plan couldn't be saved, in the words of what a person can do about it. */
export function planProblem(error: unknown, otherwise: string): string {
  if (error instanceof Error && error.message === "count_begin_pending") return "This count is being started, here or in another tab, and its answer isn’t in yet. The plan stays as it is until then. Reload the page to see what became of it.";
  if (isDeviceFull(error)) return "This browser has no room left to save the plan, so nothing was changed. Every part that was recorded stays recorded. Start the count on another device.";
  return otherwise;
}
