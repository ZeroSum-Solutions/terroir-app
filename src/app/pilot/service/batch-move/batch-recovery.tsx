"use client";

import type { CustodyScope } from "@/domains/custody/contract";
import { BatchStatus } from "./batch-status";
import { useBatchCommand } from "./use-batch-command";

/** Unanswered batch requests where the full stock screen can't open. It shows nothing when there are none. */
export function BatchRecovery({ actorUserId, scope }: { actorUserId: string; scope: CustodyScope }) {
  const move = useBatchCommand("move", actorUserId, scope), setup = useBatchCommand("setup", actorUserId, scope);
  if (![move, setup].some(command => command.pending || command.result)) return null;
  return <section aria-label="Changes waiting for an answer" className="space-y-sm">
    {move.pending || move.result ? <BatchStatus action="move" command={move} /> : null}
    {setup.pending || setup.result ? <BatchStatus action="setup" command={setup} /> : null}
  </section>;
}
