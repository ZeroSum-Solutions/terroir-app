"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import { RefusedLine, type Refused } from "./form-parts";
import { NOT_READY } from "./people-api";

/** In place of something that could not be read. Trying again is offered only when it can help. */
export function FailedRead({ refused, page, onRetry }: { refused: Refused; page: string; onRetry: () => void }) {
  if (refused.code === NOT_READY) return <p className="text-control text-ink-soft">{refused.message}</p>;
  return (
    <div className="grid justify-items-start gap-sm">
      <RefusedLine refused={refused} page={page} />
      <PressButton onClick={onRetry}>Try again</PressButton>
    </div>
  );
}
