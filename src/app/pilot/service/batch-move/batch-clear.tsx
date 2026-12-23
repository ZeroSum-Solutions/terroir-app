"use client";

import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { BatchRequest } from "@/domains/custody/batch-move";
import type { BatchCommand } from "./use-batch-command";

/** The way out when a request can't be checked any more: a person looks at the stock first, then removes it from this device. */
export function BatchClear({ action, command }: { action: BatchRequest["action"]; command: BatchCommand }) {
  const [looked, setLooked] = useState(false), move = action === "move";
  return <div className="mt-sm border-t border-rule pt-sm">
    <p>{move ? "Before clearing it, look at the bottles in both places and compare them with the stock here: they may have been moved, and the request could still arrive." : "Before clearing it, look at these deliveries in the stock here: they may be set up already, and the request could still arrive."} Clearing only removes it from this device.</p>
    <label className="flex min-h-11 items-center gap-sm"><input type="checkbox" checked={looked} disabled={command.busy} onChange={event => setLooked(event.target.checked)} />I looked at the stock.</label>
    <PressButton className="mt-xs" disabled={!looked || command.busy} onClick={() => void command.clear()}>Clear from this device</PressButton>
  </div>;
}
