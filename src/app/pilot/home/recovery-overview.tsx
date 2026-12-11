"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { loadRecoveryOverview, type RecoveryRow } from "./recovery-api";

function RecoveryPanel({ context }: { context: WorkspaceContext }) {

  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{ revision: number; rows: RecoveryRow[]; unavailable?: boolean } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void loadRecoveryOverview(context, controller.signal).then(rows => {
      if (!controller.signal.aborted) setLoaded({ revision, rows });
    }).catch(() => {
      if (!controller.signal.aborted) setLoaded({ revision, rows: [], unavailable: true });
    });
    return () => controller.abort();
  }, [context, revision]);
  const rows = loaded?.revision === revision ? loaded.rows : null;
  return <div className="grid gap-md"><p className="text-control text-ink-soft">This overview reads your current workspace and checked browser stores. It does not send, retry or discard operations. Keep the original task for confirmation and repair.</p>
      <div aria-live="polite">{!rows ? <p>Checking access and retained work…</p> : loaded?.unavailable ? <p>Recovery overview is unavailable. Recheck it or open your original task from Home.</p> : <ul aria-label="Recovery tasks" className="grid gap-sm">{rows.map(row => <li key={row.label} className="rounded-lg border border-edge p-md"><h3 className="text-control font-medium">{row.label}</h3><p className="mt-xs text-control text-ink-soft" >{row.message}</p><Link href={row.href} onClick={event => { if (!requestWorkspaceNavigation(row.href)) event.preventDefault(); }} className="mt-sm inline-flex min-h-11 items-center rounded-pill border border-edge px-md text-control focus-ring">Open {row.label === "POS observations" ? "POS observations" : row.label.toLowerCase()}</Link></li>)}</ul>}</div>
      <PressButton onClick={() => setRevision(value => value + 1)}>Recheck recovery overview</PressButton>
    </div>;
}

export function RecoveryOverview({context}:{context:WorkspaceContext}) { return <ActionIsland label="Review retained work" title="Retained work on this browser"><RecoveryPanel context={context}/></ActionIsland>; }
