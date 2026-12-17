"use client";

import Link from "next/link";
import { CalendarDays, Archive, Compass, ListChecks, PackageOpen, SlidersHorizontal, Wine } from "lucide-react";

import { ThemeToggle } from "@/app/(app)/theme-toggle";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { selectedWorkspace, workspacesSchema, workspaceHref, workspaceKey, type WorkspaceContext, type WorkspacePath } from "@/domains/personas/workspace-context";
import { installPilotSessionBridge, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

type NavigationState = { kind: "ready"; sessionRevision: number; contexts: WorkspaceContext[] } | { kind: "loading" | "signed-out" | "unavailable" };

function firstPath(context: WorkspaceContext): WorkspacePath {
  if (context.kind === "personal") return context.capabilities.collection ? "/pilot/collection" : "/pilot/discovery";
  if (context.capabilities.service) return "/pilot/service";
  if (context.capabilities.receive || context.capabilities.correct) return "/pilot/receiving";
  if (context.capabilities.count) return "/pilot/count";
  return "/pilot/discovery";
}

function sections(context: WorkspaceContext): { path: WorkspacePath; label: string }[] {
  if (context.kind === "personal") return [
    ...(context.capabilities.collection ? [{ path: "/pilot/collection" as const, label: "Collection" }] : []),
    { path: "/pilot/discovery", label: "Discover" },
  ];
  return [
    ...(context.capabilities.receive || context.capabilities.correct ? [{ path: "/pilot/today" as const, label: "Today" }] : []),
    ...(context.capabilities.service ? [{ path: "/pilot/service" as const, label: "Service" }] : []),
    ...(context.capabilities.receive || context.capabilities.correct ? [{ path: "/pilot/receiving" as const, label: "Receive" }] : []),
    ...(context.capabilities.count ? [{ path: "/pilot/count" as const, label: "Count" }] : []),
    { path: "/pilot/discovery", label: "Discover" },
  ];
}

function SectionIcon({ path }: { path: WorkspacePath }) {
  const Icon = path === "/pilot/today" ? CalendarDays : path === "/pilot/service" ? Wine : path === "/pilot/receiving" ? PackageOpen : path === "/pilot/count" ? ListChecks : path === "/pilot/collection" ? Archive : Compass;
  return <Icon size={22} strokeWidth={1.75} aria-hidden="true" />;
}

export function WorkspaceNavigation() {
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const [state, setState] = useState<NavigationState>({ kind: "loading" });
  const [sessionRevision, setSessionRevision] = useState(0);

  useEffect(() => {
    const disposeBridge = installPilotSessionBridge();
    const changed = () => { setState({ kind: "loading" }); setSessionRevision((value) => value + 1); };
    window.addEventListener("terroir:session-changed", changed);
    return () => { disposeBridge(); window.removeEventListener("terroir:session-changed", changed); };
  }, []);

  useEffect(() => {
    if (pathname === "/pilot/design") return;
    const controller = new AbortController();
    void fetch("/api/pilot/workspaces", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (controller.signal.aborted) return;
      if (response.status === 401) { setState({ kind: "signed-out" }); return; }
      const parsed = workspacesSchema.safeParse(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      setState(response.ok && parsed.success ? { kind: "ready", sessionRevision, contexts: parsed.data.contexts } : { kind: "unavailable" });
    }).catch(() => { if (!controller.signal.aborted) setState({ kind: "unavailable" }); });
    return () => controller.abort();
  }, [pathname, sessionRevision]);

  if (pathname === "/pilot/design") return null;
  const contexts = state.kind === "ready" && state.sessionRevision === sessionRevision ? state.contexts : [];
  const current = selectedWorkspace(contexts, params);

  return (
    <header className="lit-rack-workspace">
      <div>
        <div className="lit-rack-bar">
          <Link href="/pilot" onClick={(event) => { if (!requestWorkspaceNavigation("/pilot")) event.preventDefault(); }} className="lit-rack-brand focus-ring" aria-label="Terroir home"><span className="lens-orb" aria-hidden="true" /> <span>terroir</span></Link>
          {current ? (
            <label className="lit-rack-workspace-picker">
              <span className="sr-only">Authenticated workspace</span>
              <select value={workspaceKey(current)} onChange={(event) => {
                const next = contexts.find((context) => workspaceKey(context) === event.target.value);
                if (next) { const href = workspaceHref(firstPath(next), next); if (requestWorkspaceNavigation(href)) router.push(href); }
              }} className="focus-ring">
                {contexts.map((context) => <option key={workspaceKey(context)} value={workspaceKey(context)}>{context.kind === "business" ? `${context.venueName} · ${context.tenantName}` : `${context.tenantName} · Personal`}</option>)}
              </select>
            </label>
          ) : null}
          {current ? <Link href={workspaceHref("/pilot/start", current)} onClick={(event) => { if (!requestWorkspaceNavigation(workspaceHref("/pilot/start", current))) event.preventDefault(); }} className="lit-rack-personalize focus-ring" aria-label="Personalize"><SlidersHorizontal size={20} aria-hidden="true" /><span className="lit-rack-personalize-label">Personalize</span></Link> : null}
        </div>
        <div className="lit-rack-theme"><ThemeToggle /></div>
        {current ? <nav aria-label="Workspace sections" className="lit-rack-tabs">
          {sections(current).map(({ path, label }) => <Link key={path} href={workspaceHref(path, current)} onClick={(event) => { if (!requestWorkspaceNavigation(workspaceHref(path, current))) event.preventDefault(); }} aria-current={pathname === path ? "page" : undefined} className="focus-ring"><SectionIcon path={path} /><span>{label}</span></Link>)}
        </nav> : contexts.length > 0 ? <nav aria-label="Choose an authenticated workspace" className="lit-rack-chooser">
          {contexts.map((context) => <Link key={workspaceKey(context)} href={workspaceHref(firstPath(context), context)} onClick={(event) => { if (!requestWorkspaceNavigation(workspaceHref(firstPath(context), context))) event.preventDefault(); }} className="focus-ring">{context.tenantName}{context.kind === "business" ? ` · ${context.venueName}` : " · Personal"}</Link>)}
        </nav> : state.kind === "unavailable" ? <div className="lit-rack-chooser"><p className="text-control text-grey">Workspace navigation is unavailable.</p><button type="button" className="mt-xs min-h-11 rounded-pill border border-rule px-md text-control focus-ring" onClick={() => setSessionRevision((value) => value + 1)}>Retry navigation</button></div> : null}
      </div>
    </header>
  );
}
