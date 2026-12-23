"use client";
import { useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import { receivingScopeQuery } from "../history-api";

/**
 * Downloads every past receipt. The file is held until all of it has arrived:
 * a connection that drops halfway saves nothing, never a short list that looks whole.
 */
export function ReceiptDownload({ scope }: { scope: ReceivingScope }) {
  const [busy, setBusy] = useState(false); const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null); const urls = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const held = urls.current;
    const cancel = () => { active.current?.abort(); active.current = null; setBusy(false);
      for (const [url, timer] of held) { clearTimeout(timer); URL.revokeObjectURL(url); } held.clear(); };
    window.addEventListener("terroir:session-changed", cancel);
    return () => { cancel(); window.removeEventListener("terroir:session-changed", cancel); };
  }, []);
  async function download() {
    if (active.current) return;
    const controller = new AbortController(); active.current = controller; setBusy(true); setNotice("Getting every receipt…");
    try {
      const response = await fetch(`/api/pilot/receiving/export${receivingScopeQuery(scope)}`, { cache: "no-store", signal: controller.signal });
      if (response.status === 401 || response.status === 403) { setNotice("You don’t have the right to download these receipts. Sign in again or ask an owner."); return; }
      if (!response.ok || !response.headers.get("Content-Type")?.startsWith("text/csv")) throw new Error("export_unavailable");
      const file = await response.blob(); if (controller.signal.aborted) return;
      const url = URL.createObjectURL(file); urls.current.set(url, setTimeout(() => { URL.revokeObjectURL(url); urls.current.delete(url); }, 60_000));
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = "terroir-receipt-history.csv";
      document.body.append(anchor); anchor.click(); anchor.remove();
      setNotice("The download has started. It holds every past receipt, whatever the search shows. Changes saved while it was being prepared may be missing.");
    } catch { if (!controller.signal.aborted) setNotice("The download didn’t finish, so no file was saved. Try again."); }
    finally { if (active.current === controller) { active.current = null; setBusy(false); } }
  }
  return <div><PressButton busy={busy} onClick={() => void download()}>Download past receipts (CSV)</PressButton>
    <p role="status" className="mt-xs text-control text-ink-soft">{notice}</p></div>;
}
