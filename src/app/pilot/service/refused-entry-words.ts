import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { StockWorkspace } from "@/domains/custody/stock-read";

const isUndo = (request: PhysicalRequest) => (request.action === "service" || request.action === "write_off") && request.command.kind === "undo";
/** Only an open bottle has a level someone can count again. */
function countAgain(request: PhysicalRequest, workspace: StockWorkspace): string {
  const id = "bottleId" in request.command ? request.command.bottleId : null;
  return workspace.bottles.some(({ bottle }) => bottle.bottleId === id && bottle.status === "open") ? " If the amount left is wrong, count the bottle again." : "";
}

/** What a refused entry means, read from the saved entry itself so the words are still there after a reload. */
export function refusedWords(request: PhysicalRequest, status: "stale" | "conflict", workspace: StockWorkspace): string {
  const undo = isUndo(request);
  if (status === "conflict") return `Not recorded: this entry doesn’t match what is stored. Discard it and reload${undo ? "." : " to try again."}`;
  return undo ? `Not recorded: this bottle was counted or changed after that entry. Discard it and reload.${countAgain(request, workspace)}`
    : "Not recorded: stock changed since you started. Discard it and reload to try again.";
}
/** After the discard. A refused undo would be refused again, so nobody is told to enter it again. */
export function discardedWords(request: PhysicalRequest | undefined, workspace: StockWorkspace): string {
  return request && isUndo(request) ? `Discarded. Stock is reloading.${countAgain(request, workspace)}` : "Discarded. Stock is reloading; enter it again once it shows.";
}
