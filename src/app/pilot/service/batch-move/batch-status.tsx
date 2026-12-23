"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BatchRequest } from "@/domains/custody/batch-move";
import { BatchClear } from "./batch-clear";
import { doneWords, partialWords, stoppedWords, unansweredWords } from "./batch-words";
import type { BatchCommand } from "./use-batch-command";

/** Something this person has to know or do about a batch. */
export const batchNeedsLook = (command: BatchCommand) => command.pending !== null || command.unreadable;

/** What happened to the last batch, and the only ways on from one whose answer never arrived. That one can be checked at any time. */
export function BatchStatus({ action, command, placeName = () => "the new place", onRetry, disabled = false }: {
  action: BatchRequest["action"]; command: BatchCommand; placeName?: (id: string) => string; onRetry?: () => void; disabled?: boolean;
}) {
  const { pending, result, busy, clearable } = command;
  const replayed = result?.receipts.some(receipt => receipt.replayed);
  const some = result && action === "setup" ? partialWords(result) : null, stop = result ? stoppedWords(action, result) : null;
  return <div className="min-w-0 break-words text-control">
    <div role="status">
      {result?.receipts.length ? <p className="font-medium">{doneWords(result, placeName)}{replayed ? " It was already recorded, so it wasn’t recorded twice." : ""}</p> : null}
      {some ? <p className="font-medium">{some}</p> : null}
      {stop ? <p className="text-risk-ink">{stop}</p> : null}
      {!pending && command.unreadable ? <p className="text-risk-ink">{clearable ? `This device can’t read a ${action === "move" ? "move" : "set-up"} of several bottles it saved before, so no new one can be sent.` : "This device can’t read what was sent before, so nothing new can be sent. Reload the page."}</p> : null}
      {pending && !busy ? <p className="text-risk-ink">{unansweredWords(pending)}</p> : null}
    </div>
    {pending && !busy ? <PressButton className="mt-sm" disabled={disabled} onClick={onRetry ?? (() => void command.retry())}>Check again</PressButton> : null}
    {clearable ? <BatchClear key={pending?.operationKey ?? "unreadable"} action={action} command={command} /> : null}
  </div>;
}
