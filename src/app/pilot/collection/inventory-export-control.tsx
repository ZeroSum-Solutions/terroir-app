"use client";
import { useWorkspaceAccess } from "../service/workspace-access";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { HistoryLink } from "./history-link";
import { inventoryCsv, inventorySnapshotSchema } from "./inventory-export";

export function InventoryExportControl({ data }: { data: CollectionWorkspace }) {
  const accessCurrent = useWorkspaceAccess();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);
  const leases = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const cancel = () => {
      active.current?.abort(); active.current = null; setBusy(false);
      for (const [url, timer] of leases.current) { clearTimeout(timer); URL.revokeObjectURL(url); }
      leases.current.clear();
    };
    window.addEventListener("terroir:session-changed", cancel);
    return () => { cancel(); window.removeEventListener("terroir:session-changed", cancel); };
  }, []);
  async function download() {
    if (!accessCurrent() || active.current) return;
    const controller = new AbortController(); active.current = controller; setBusy(true); setNotice("");
    try {
      const response = await fetch(`/api/pilot/collection/export?tenantId=${encodeURIComponent(data.scope.tenantId)}`,
        { cache: "no-store", credentials: "same-origin", signal: controller.signal });
      const parsed = inventorySnapshotSchema.safeParse(await response.json());
      if (controller.signal.aborted || !accessCurrent()) return;
      if (!response.ok || !parsed.success || parsed.data.actorUserId !== data.actorUserId
        || parsed.data.scope.actorId !== data.scope.actorId || parsed.data.scope.tenantId !== data.scope.tenantId) throw new Error("export_denied");
      const url = URL.createObjectURL(new Blob(["\uFEFF", inventoryCsv(parsed.data)], { type: "text/csv;charset=utf-8" }));
      try {
        const anchor = document.createElement("a"); anchor.href = url;
        anchor.download = `terroir-inventory-${parsed.data.generatedAt.replaceAll(":", "-")}.csv`;
        document.body.append(anchor); anchor.click(); anchor.remove();
        const timer = setTimeout(() => { URL.revokeObjectURL(url); leases.current.delete(url); }, 60_000);
        leases.current.set(url, timer);
      } catch (error) { URL.revokeObjectURL(url); throw error; }
      setNotice(`Download started for the inventory snapshot read at ${parsed.data.generatedAt}. ${parsed.data.rows.length} bottles included. Check your downloads to confirm the file was saved.`);
    } catch { if (!controller.signal.aborted && accessCurrent()) setNotice("Export could not be authorized or read. Retry from your current collection."); }
    finally { if (active.current === controller) { active.current = null; setBusy(false); } }
  }
  return <section className="grid gap-xs rounded-card border border-edge p-md" aria-label="Inventory snapshot export">
    <PressButton busy={busy} onClick={() => void download()}>Download all bottles (CSV)</PressButton>
    <p className="text-control text-ink-soft">Downloads every bottle, including any hidden by filters, with its wine, place, status and bottle ID. Photos aren’t included. Keep the file private; it isn’t a backup.</p>
    <p role="status" aria-atomic="true" className="text-control text-ink-soft">{notice}</p>
    <HistoryLink>Where your bottles have been, and those that left</HistoryLink>
  </section>;
}
