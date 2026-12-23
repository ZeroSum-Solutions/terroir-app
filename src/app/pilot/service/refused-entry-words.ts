import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { refusalWords } from "./physical-refusals";

const isUndo = (request: PhysicalRequest) => (request.action === "service" || request.action === "write_off") && request.command.kind === "undo";
/** A count made since may already have found this wine gone, so entering it again could take it off twice. */
const CHECK_FIRST = "Before you enter it again, check this bottle’s history: a later count may already include it.";
const tookWine = (request: PhysicalRequest) => request.action === "service" && (request.command.kind === "pour" || request.command.kind === "waste");
/** Only an open bottle has a level to count. Read from current stock only: a refusal means the stock shown was out of date. */
function needsCount(request: PhysicalRequest, workspace: StockWorkspace): string {
  const id = "bottleId" in request.command ? request.command.bottleId : null;
  return workspace.bottles.some(({ bottle }) => bottle.bottleId === id && bottle.status === "open") ? " If the amount left is wrong, the bottle needs a new count." : "";
}

/** What a refused entry means, read from the saved entry itself so the words are still there after a reload. */
export function refusedWords(request: PhysicalRequest, status: "stale" | "conflict", refusalCode?: string): string {
  const own = refusalWords(refusalCode);
  if (own) return own.notice;
  // The Count screen names its own next step: neither of these can be sent again with a different answer.
  if (request.action === "count") return `Not recorded: ${status === "stale" ? "stock changed after this count started" : "this count doesn’t match what is stored"}, so it can’t be recorded. Use “Discard and reload stock”, then “Discard this count and start over”.`;
  if (request.action === "begin_count") return "Not recorded: this count didn’t start. Use “Discard and reload stock”, then start the part shown below, or plan a new count if none is left.";
  const undo = isUndo(request);
  if (tookWine(request)) return `Not recorded: ${status === "stale" ? "stock changed since you started" : "this entry doesn’t match what is stored"}. Discard it and reload. ${CHECK_FIRST}`;
  if (status === "conflict") return `Not recorded: this entry doesn’t match what is stored. Discard it and reload${undo ? "." : " to try again."}`;
  return undo ? "Not recorded: this bottle was counted or changed after that entry. Discard it and reload."
    : "Not recorded: stock changed since you started. Discard it and reload to try again.";
}
/** After the discard. A refused undo would be refused again, so nobody is told to enter it again. */
export function discardedWords(request: PhysicalRequest | undefined, workspace: StockWorkspace, stockCurrent: boolean, refusalCode?: string): string {
  const own = refusalWords(refusalCode);
  if (own) return own.discarded;
  if (request?.action === "count") return "Discarded. This count can’t be recorded. Use “Discard this count and start over”.";
  if (request?.action === "begin_count") return "Discarded. That count didn’t start. Once stock shows, start the part shown below, or plan a new count if none is left.";
  if (request && tookWine(request)) return `Discarded.${stockCurrent ? "" : " Stock is reloading."} ${CHECK_FIRST}`;
  return request && isUndo(request) ? `Discarded.${stockCurrent ? needsCount(request, workspace) : " Stock is reloading."}` : "Discarded. Stock is reloading; enter it again once it shows.";
}
