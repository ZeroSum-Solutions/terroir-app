"use client";

import { useState } from "react";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { LocatedBottle, StockWorkspace } from "@/domains/custody/stock-read";
import { createDisposalCommand } from "@/domains/custody/write-off";
import { disposalInput, disposalMissing, disposalOutdated, goneCommand, type DisposalChoice, type DisposalKind, type SentCommand } from "./service-disposal";
import type { ServiceNotice } from "./service-storage-controls";

const NOTHING: ServiceNotice = { message: "", tone: "retained" };

/** The write-off or whole sale being confirmed on the chosen bottle. It is kept on this page only, never on the
    device: leaving before it is sent loses the choice and nothing else. Once sent, the journal is its only record. */
export function useDisposalChoice({ data, selected, sentKey, sent, confirmed, adoptions, reloads, locked, finished, current, sending, submit, notify, select }: {
  data: StockWorkspace; selected: LocatedBottle | undefined; /** The key of the entry in the journal. */ sentKey: string | undefined; /** What that entry says, unless it was refused. */ sent: SentCommand | null; /** It is recorded. */ confirmed: boolean; adoptions: number; /** How many of them were this window loading the stored entries. */ reloads: number; locked: boolean; /** A recorded entry is still on screen. */ finished: boolean;
  current: () => boolean; /** On its way out, before the journal says so. */ sending: () => boolean; submit: (request: PhysicalRequest, refused: string) => Promise<void>; notify: (notice: ServiceNotice) => void; /** Makes this the chosen bottle; false when that couldn't be saved. */ select: (id: string) => boolean;
}) {
  const [choice, setChoice] = useState<DisposalChoice | null>(null);
  const recordedKey = confirmed ? sentKey : undefined;
  const [seen, setSeen] = useState({ adoptions, reloads, recordedKey });
  const adopted = seen.adoptions !== adoptions, reloaded = seen.reloads !== reloads, overtaken = seen.recordedKey !== recordedKey && !!recordedKey;
  if (adopted || seen.recordedKey !== recordedKey) setSeen({ adoptions, reloads, recordedKey });
  if (choice) {
    const { bottleId, stateVersion } = choice.row.bottle, gone = goneCommand(sent, bottleId), hidden = bottleId !== selected?.bottle.bottleId;
    // Sent, or its bottle was written off or sold from another window: the journal says what happened, so nothing is said here.
    if (sentKey === choice.operationKey || gone && stateVersion <= gone.expectedVersion) setChoice(null);
    // A choice for a bottle that is no longer the chosen one can't be seen, so nothing is said about it either.
    else if (hidden && !adopted) setChoice(null);
    // Another entry was recorded, or other entries were saved. Sending this now could replace the only proof that a
    // saved entry was recorded; choosing again clears that entry first.
    else if (overtaken || adopted) {
      setChoice(null);
      notify({ message: overtaken ? "Another entry was recorded after you chose this, so the choice was cleared. It wasn’t sent. Choose again."
        : reloaded ? "The saved entries were loaded here, so the choice was cleared. It wasn’t sent. Choose again."
        : "Entries changed in another window, so the choice here was cleared. It wasn’t sent.", tone: "retained", unsent: { after: sentKey ?? "" } });
    }
  }
  const shown = choice && choice.row.bottle.bottleId === selected?.bottle.bottleId ? choice : null;
  function choose(id: string, kind: DisposalKind) {
    const row = data.bottles.find(({ bottle }) => bottle.bottleId === id);
    if (locked || !current() || sending() || row?.bottle.status !== "sealed" || !select(id)) return;
    notify(NOTHING);
    setChoice({ operationKey: crypto.randomUUID(), kind, row, reason: "", note: "" });
  }
  async function send() {
    if (!shown || !selected || locked || finished || !current() || sending() || disposalMissing(shown) || disposalOutdated(shown, selected)) return;
    const { operationKey, row: { bottle } } = shown;
    let command;
    try { command = createDisposalCommand(bottle, data.scope, disposalInput(shown)); }
    catch { notify({ message: "This couldn’t be sent as it is. Check the reason and the note.", tone: "risk", refused: bottle.bottleId }); return; }
    await submit({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey, action: "write_off", command }, bottle.bottleId);
  }
  return { choice: shown, choose, send, change: (patch: Partial<Pick<DisposalChoice, "reason" | "note">>) => { notify(NOTHING); setChoice(now => now && { ...now, ...patch }); },
    clear: () => setChoice(null), cancel: () => { if (!sending()) { setChoice(null); notify(NOTHING); } } };
}
