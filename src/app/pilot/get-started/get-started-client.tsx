"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { RouteDataError, RouteDataLoading } from "@/components/route-data-state";
import { selectedWorkspace, workspaceKey, workspacesSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { SetupGuide } from "./setup-guide";
import { guideHref } from "./setup-guide-plan";

type State = { kind: "ready"; contexts: WorkspaceContext[]; revision: number } | { kind: "loading" | "signed-out" | "unavailable" };

const LINK = "inline-flex min-h-11 items-center rounded-pill border border-edge px-md text-control focus-ring";

function GuideTitle() {
  return <h1 className="mb-lg font-serif text-heading-sm">Setup guide</h1>;
}

export function GetStartedClient() {
  const params = useSearchParams();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const changed = () => {
      setState({ kind: "loading" });
      setRevision((value) => value + 1);
    };
    window.addEventListener("terroir:session-changed", changed);
    return () => window.removeEventListener("terroir:session-changed", changed);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/pilot/workspaces", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (controller.signal.aborted) return;
      if (response.status === 401) { setState({ kind: "signed-out" }); return; }
      const data = workspacesSchema.safeParse(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      setState(response.ok && data.success ? { kind: "ready", contexts: data.data.contexts, revision } : { kind: "unavailable" });
    }).catch(() => { if (!controller.signal.aborted) setState({ kind: "unavailable" }); });
    return () => controller.abort();
  }, [revision]);

  if (state.kind === "loading" || (state.kind === "ready" && state.revision !== revision)) {
    return <><GuideTitle /><RouteDataLoading label="Loading your workspaces…" /></>;
  }
  if (state.kind === "signed-out") {
    return <><GuideTitle /><p className="text-control text-ink-soft">Start by <Link href="/pilot" className="underline focus-ring">signing in</Link>.</p></>;
  }
  if (state.kind !== "ready") {
    return <><GuideTitle /><RouteDataError title="Your workspaces are unavailable" description="The setup guide could not load your workspaces. Check your connection and try again." onRetry={() => { setState({ kind: "loading" }); setRevision((value) => value + 1); }} /></>;
  }
  const selected = selectedWorkspace(state.contexts, params);
  if (!selected) {
    return (
      <>
        <GuideTitle />
        {state.contexts.length === 0
          ? <p className="text-control text-ink-soft">No workspace is assigned to this account yet.</p>
          : <section aria-labelledby="setup-guide-choose" className="grid gap-md">
              <h2 id="setup-guide-choose" className="font-serif text-subheading">Choose a workspace</h2>
              <p className="text-control text-ink-soft">The guide follows the access you have in the workspace you choose.</p>
              <div className="flex flex-wrap gap-sm">
                {state.contexts.map((context) => {
                  const href = guideHref(context);
                  return <Link key={workspaceKey(context)} href={href} onClick={(event) => { if (!requestWorkspaceNavigation(href)) event.preventDefault(); }} className={LINK}>{context.kind === "business" ? `${context.venueName} · ${context.tenantName}` : `${context.tenantName} · Personal`}</Link>;
                })}
              </div>
            </section>}
      </>
    );
  }
  return <SetupGuide key={workspaceKey(selected)} context={selected} />;
}
