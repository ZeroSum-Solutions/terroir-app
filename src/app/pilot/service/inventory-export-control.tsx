"use client";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import { loadInventoryCsv } from "./inventory-export-api";

export function InventoryExportControl({ actorUserId, scope, venueName }: { actorUserId: string; scope: CustodyScope; venueName: string }) {
  const identity = `${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`;
  const [state, setState] = useState({ identity, busy: false, message: "", failed: false });
  const generation = useRef(0), inFlight = useRef(false), controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const invalidate = () => { ++generation.current; controller.current?.abort(); inFlight.current = false; };
    const session = () => { invalidate(); setState({ identity, busy: false, failed: true, message: "Session changed. Request a fresh inventory export after signing in." }); };
    window.addEventListener("terroir:session-changed", session);
    return () => { invalidate(); window.removeEventListener("terroir:session-changed", session); };
  }, [identity]);
  async function download() {
    if (inFlight.current) return;
    const token = ++generation.current; inFlight.current = true; const abort = new AbortController(); controller.current = abort;
    setState({ identity, busy: true, failed: false, message: "Reading current venue inventory…" });
    try {
      const result = await loadInventoryCsv(actorUserId, scope, abort.signal);
      if (token !== generation.current || abort.signal.aborted) return;
      const url = URL.createObjectURL(result.content), link = document.createElement("a");
      try { link.href = url; link.download = result.filename; document.body.append(link); link.click(); }
      finally { link.remove(); URL.revokeObjectURL(url); }
      setState({ identity, busy: false, failed: false,
        message: `${result.filename} · ${result.rowCount} additive inventory rows. Observed across ${result.observation.startedAt}–${result.observation.completedAt} (UTC); records may change during export.` });
    } catch {
      if (token === generation.current && !abort.signal.aborted) setState({ identity, busy: false, failed: true, message: "Inventory export is unavailable or access changed. No file was downloaded. Request a fresh export." });
    } finally { if (token === generation.current) { inFlight.current = false; controller.current = null; } }
  }
  const live = state.identity === identity ? state : { identity, busy: false, failed: false, message: "" };
  return <section aria-label="Venue inventory export" className="rounded-card border border-edge p-md">
    <h3 className="font-serif text-subheading">Venue inventory export</h3>
    <p className="mt-xs break-words text-control text-ink-soft">{venueName}. Fresh read of sealed lot remainders and exact sealed/open bottles. Closed and retired bottles, private costs and media are excluded.</p>
    <p className="mt-xs text-control text-ink-soft">The file records its UTC read window. Records may change during export; this is a multiquery observation, not an atomic snapshot or backup.</p>
    <PressButton className="mt-md min-h-11 max-w-full whitespace-normal" busy={live.busy} disabled={live.busy} onClick={() => void download()}>Export current inventory</PressButton>
    <p role="status" aria-live="polite" className={`mt-sm break-all text-control ${live.failed ? "text-risk-ink" : "text-ink-soft"}`}>{live.message}</p>
  </section>;
}
