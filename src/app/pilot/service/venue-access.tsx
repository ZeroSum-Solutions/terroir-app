"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { workspacesSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { readFetch } from "@/lib/pilot/read-fetch";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { scopeQuery } from "./physical-client-api";

/**
 * What the signed-in person may do at a venue, read from /api/pilot/workspaces.
 * This only decides what the screen offers. The server still checks every write:
 * service and bottle set-up need `can_service`, counts need `can_count`.
 */
type Capabilities = WorkspaceContext["capabilities"];
type AccessRead = { state: "checking" } | { state: "unavailable"; refused: boolean } | { state: "ready"; contexts: WorkspaceContext[] };
type AccessValue = { read: AccessRead; retry: () => void };
const VenueAccessContext = createContext<AccessValue | null>(null);

export function VenueAccessProvider({ children }: { children: ReactNode }) {
  const [epoch, setEpoch] = useState(0);
  const [result, setResult] = useState<{ epoch: number; read: AccessRead } | null>(null);
  const retry = useCallback(() => setEpoch(value => value + 1), []);
  useEffect(() => {
    window.addEventListener("terroir:session-changed", retry);
    return () => window.removeEventListener("terroir:session-changed", retry);
  }, [retry]);
  useEffect(() => {
    const controller = new AbortController();
    void readFetch("/api/pilot/workspaces", { cache: "no-store", signal: controller.signal }).then(async response => {
      const parsed = workspacesSchema.safeParse(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      setResult({ epoch, read: response.ok && parsed.success ? { state: "ready", contexts: parsed.data.contexts } : { state: "unavailable", refused: !response.ok && response.status < 500 } });
    }).catch(() => { if (!controller.signal.aborted) setResult({ epoch, read: { state: "unavailable", refused: false } }); });
    return () => controller.abort();
  }, [epoch]);
  // A session change hides the previous answer at once instead of showing it until the new read lands.
  const read: AccessRead = result?.epoch === epoch ? result.read : { state: "checking" };
  // Safe beside an open entry: the screens inside stay mounted while this reads again. A refusal would only be repeated.
  useRetryOnReconnect(read.state === "unavailable" && !read.refused, retry);
  return <VenueAccessContext.Provider value={{ read, retry }}>{children}</VenueAccessContext.Provider>;
}

/** `capabilities` is missing or null when what this person may do elsewhere at the venue is not known. */
export type VenueAbility = { state: "allowed"; capabilities?: Capabilities } | { state: "checking" } | { state: "unavailable"; retry: () => void }
  | { state: "denied"; capabilities: Capabilities | null };

/** Without a provider (component tests, embedded use) the screen defers wholly to the server. */
export function useVenueAbility(tenantId: string, venueId: string, capability: "service" | "count"): VenueAbility {
  const access = useContext(VenueAccessContext);
  if (!access) return { state: "allowed" };
  const { read, retry } = access;
  if (read.state === "checking") return { state: "checking" };
  if (read.state === "unavailable") return { state: "unavailable", retry };
  const match = read.contexts.find(context => context.kind === "business" && context.tenantId === tenantId && context.venueId === venueId);
  if (match?.capabilities[capability]) return { state: "allowed", capabilities: match.capabilities };
  return { state: "denied", capabilities: match?.capabilities ?? null };
}

const LINKS = { service: ["Service", "/pilot/service"], count: ["Stock count", "/pilot/count"], receive: ["Receive stock", "/pilot/receiving"] } as const;

/** Short explanation plus a way back to what this person can do. */
export function AccessNote({ ability, task, selection, viewOnly }: {
  ability: VenueAbility; task: "service" | "count"; viewOnly?: boolean;
  selection: { businessId: string; venueId: string };
}) {
  if (ability.state === "allowed") return null;
  if (ability.state === "checking") return <p role="status" className="text-control text-ink-soft">Checking what you can do here…</p>;
  if (ability.state === "unavailable") return <div className="rounded-card border border-rule bg-surface shadow-card p-md">
    <p role="status" className="text-control">We couldn&rsquo;t check what you can do at this venue, so {task === "service" ? "pours and bottle changes" : "counting"} are hidden for now.</p>
    <PressButton className="mt-sm" onClick={ability.retry}>Check again</PressButton>
  </div>;
  const caps = ability.capabilities;
  const others = (Object.keys(LINKS) as (keyof typeof LINKS)[]).filter(key => key !== task && caps?.[key]);
  const what = task === "service" ? "record pours, waste, or open and close bottles" : "count stock";
  return <section aria-label="Your access" className="rounded-card border border-rule bg-surface shadow-card p-md">
    <h3 className="font-serif text-subheading">You can&rsquo;t {what} here</h3>
    <p className="mt-xs text-control text-ink-soft">Your account at this venue doesn&rsquo;t include {task === "service" ? "Service" : "Stock count"}.{viewOnly ? " You can still look up stock below." : ""} Ask the restaurant’s owner if you need it.</p>
    {others.length ? <nav aria-label="What you can do" className="mt-sm flex flex-wrap gap-md">
      {others.map(key => { const [label, path] = LINKS[key]; const href = `${path}${scopeQuery(selection)}`;
        return <Link key={key} href={href} className="inline-flex min-h-11 items-center text-control underline focus-ring" onClick={event => { if (!requestWorkspaceNavigation(href)) event.preventDefault(); }}>Go to {label}</Link>; })}
    </nav> : <Link href="/pilot" className="mt-sm inline-flex min-h-11 items-center text-control underline focus-ring" onClick={event => { if (!requestWorkspaceNavigation("/pilot")) event.preventDefault(); }}>Back to start</Link>}
  </section>;
}
