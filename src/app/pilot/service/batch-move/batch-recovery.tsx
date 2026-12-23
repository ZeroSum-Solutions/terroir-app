"use client";

import type { CustodyScope } from "@/domains/custody/contract";
import { batchNeedsLook, BatchStatus } from "./batch-status";
import { useBatchCommand } from "./use-batch-command";

/** Unanswered batch requests where the full stock screen can't open. It shows nothing when there are none. `onRecorded`: stock shown beside it is behind. */
export function BatchRecovery({ actorUserId, scope, onRecorded }: { actorUserId: string; scope: CustodyScope; onRecorded: () => void }) {
  const options = { onRecorded, onElsewhere: onRecorded };
  const move = useBatchCommand("move", actorUserId, scope, options), setup = useBatchCommand("setup", actorUserId, scope, options);
  const shown = [move, setup].map(command => batchNeedsLook(command) || command.result !== null);
  if (!shown.includes(true)) return null;
  return <section aria-label="Changes waiting for an answer" className="space-y-sm">
    {shown[0] ? <BatchStatus action="move" command={move} /> : null}
    {shown[1] ? <BatchStatus action="setup" command={setup} /> : null}
  </section>;
}
