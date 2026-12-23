"use client";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import { InventoryExportTooLargeError, loadInventoryCsv } from "./inventory-export-api";
import { plural, timeInSentence } from "./service-words";

export function InventoryExportControl({ actorUserId, scope, venueName }: { actorUserId: string; scope: CustodyScope; venueName: string }) {
  const identity = `${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`;
  const [state, setState] = useState({ identity, busy: false, message: "", failed: false });
  const generation = useRef(0), inFlight = useRef(false), controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const invalidate = () => { ++generation.current; controller.current?.abort(); inFlight.current = false; };
    const session = () => { invalidate(); setState({ identity, busy: false, failed: true, message: "You signed in or out. Download the stock list again." }); };
    window.addEventListener("terroir:session-changed", session);
    return () => { invalidate(); window.removeEventListener("terroir:session-changed", session); };
  }, [identity]);
  async function download() {
    if (inFlight.current) return;
    const token = ++generation.current; inFlight.current = true; const abort = new AbortController(); controller.current = abort;
    setState({ identity, busy: true, failed: false, message: "Getting the stock list…" });
    try {
      const result = await loadInventoryCsv(actorUserId, scope, abort.signal);
      if (token !== generation.current || abort.signal.aborted) return;
      const url = URL.createObjectURL(result.content), link = document.createElement("a");
      try { link.href = url; link.download = result.filename; document.body.append(link); link.click(); }
      finally { link.remove(); URL.revokeObjectURL(url); }
      setState({ identity, busy: false, failed: false,
        message: `Downloaded ${result.filename}: ${plural(result.rowCount, "row")}, stock as of ${timeInSentence(result.observation.completedAt)}.` });
    } catch (error) {
      if (token === generation.current && !abort.signal.aborted) setState({ identity, busy: false, failed: true, message: error instanceof InventoryExportTooLargeError ? error.message : "The stock list couldn’t download. Nothing was saved. Try again." });
    } finally { if (token === generation.current) { inFlight.current = false; controller.current = null; } }
  }
  const live = state.identity === identity ? state : { identity, busy: false, failed: false, message: "" };
  return <section aria-label="Stock list download" className="min-w-0">
    <p className="break-words text-control text-ink-soft">Sealed and open bottles at {venueName} right now. Finished bottles, costs and photos are left out. Stock can change while the file is made, so it is not a backup.</p>
    <PressButton className="mt-md min-h-11 max-w-full whitespace-normal" busy={live.busy} disabled={live.busy} onClick={() => void download()}>Download stock list</PressButton>
    <p role="status" aria-live="polite" className={`mt-sm break-all text-control ${live.failed ? "text-risk-ink" : "text-ink-soft"}`}>{live.message}</p>
  </section>;
}
