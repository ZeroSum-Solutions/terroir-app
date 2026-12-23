"use client";

import { useState } from "react";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { LocatedBottle, StockWorkspace } from "@/domains/custody/stock-read";
import { createDisposalCommand } from "@/domains/custody/write-off";
import { disposalInput, disposalMissing, disposalOutdated, type DisposalChoice, type DisposalKind } from "./service-disposal";
import type { ServiceNotice } from "./service-storage-controls";

const NOTHING: ServiceNotice = { message: "", tone: "retained" };

/** The write-off or whole sale being confirmed on the chosen bottle. It is kept on this page only, never on the
    device: leaving before it is sent loses the choice and nothing else. Once sent, the journal is its only record. */
export function useDisposalChoice({ data, selected, sentKey, adoptions, locked, current, sending, submit, notify, select }: {
  data: StockWorkspace; selected: LocatedBottle | undefined; /** The key of the entry in the journal. */ sentKey: string | undefined; adoptions: number; locked: boolean;
  current: () => boolean; /** On its way out, before the journal says so. */ sending: () => boolean; submit: (request: PhysicalRequest, refused: string) => Promise<void>; notify: (notice: ServiceNotice) => void; /** Makes this the chosen bottle; false when that couldn't be saved. */ select: (id: string) => boolean;
}) {
  const [choice, setChoice] = useState<DisposalChoice | null>(null);
  // Sent: from here the journal says what happened to it. Another window's entries: the choice was made beside different ones.
  const [seen, setSeen] = useState(adoptions);
  if (seen !== adoptions) { setSeen(adoptions); if (choice) { setChoice(null); notify({ message: "Entries changed in another window, so the choice here was cleared. It wasn’t sent.", tone: "retained" }); } }
  else if (choice && sentKey === choice.operationKey) setChoice(null);
  const shown = choice && choice.row.bottle.bottleId === selected?.bottle.bottleId ? choice : null;
  function choose(id: string, kind: DisposalKind) {
    const row = data.bottles.find(({ bottle }) => bottle.bottleId === id);
    if (locked || !current() || sending() || row?.bottle.status !== "sealed" || !select(id)) return;
    notify(NOTHING);
    setChoice({ operationKey: crypto.randomUUID(), kind, row, reason: "", note: "" });
  }
  async function send() {
    if (!shown || !selected || locked || !current() || sending() || disposalMissing(shown) || disposalOutdated(shown, selected)) return;
    const { operationKey, row: { bottle } } = shown;
    let command;
    try { command = createDisposalCommand(bottle, data.scope, disposalInput(shown)); }
    catch { notify({ message: "This couldn’t be sent as it is. Check the reason and the note.", tone: "risk", refused: bottle.bottleId }); return; }
    await submit({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey, action: "write_off", command }, bottle.bottleId);
  }
  return { choice: shown, choose, send, change: (patch: Partial<Pick<DisposalChoice, "reason" | "note">>) => setChoice(now => now && { ...now, ...patch }),
    clear: () => setChoice(null), cancel: () => { if (!sending()) { setChoice(null); notify(NOTHING); } } };
}
