"use client";
import Link from "next/link";
import { useEffect, useState, type RefObject } from "react";
import { Archive, Compass, ListChecks, PackageOpen, Wine } from "lucide-react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { readPreference, type PersonaPreference } from "@/domains/personas/preferences";
import { homeActions } from "@/domains/personas/workspace-home";
import { workspaceHref, workspaceKey, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { RecoveryOverview } from "./recovery-overview";

export function WorkspaceHome({ contexts, current, headingRef, submitting, signOut, choose }: { contexts: WorkspaceContext[]; current: WorkspaceContext | null; headingRef: RefObject<HTMLHeadingElement | null>; submitting: boolean; signOut: () => void; choose: (context: WorkspaceContext) => void }) {
  const [preference, setPreference] = useState<PersonaPreference | null>(null);
  useEffect(() => { let value: PersonaPreference | null = null; try { value = readPreference(localStorage); } catch { /* Ordering is optional. */ } queueMicrotask(() => setPreference(value)); }, []);
  if (!current) return <section className="grid gap-md"><h1 className="font-serif text-heading-sm focus-ring" ref={headingRef} tabIndex={-1}>Where are you working?</h1><p className="text-control text-ink-soft">Choose a venue or your private collection.</p><ul aria-label="Your venues and collections" className="grid gap-sm">{contexts.map(context => <li key={workspaceKey(context)}><PressButton className="w-full rounded-card py-md text-left" onClick={() => choose(context)}>{context.kind === "business" ? `${context.venueName} · ${context.tenantName}` : `${context.tenantName} · Personal collection`}</PressButton></li>)}</ul><PressButton disabled={submitting} onClick={signOut}>Sign out</PressButton></section>;
  const actions = homeActions(current, preference);
  return <div className="grid gap-lg"><section className="border-b border-rule pb-lg"><p className="text-caption uppercase tracking-wide text-ink-soft">{current.kind === "personal" ? "Your private collection" : current.tenantName}</p><h1 className="mt-xs font-serif text-heading-sm focus-ring break-words" ref={headingRef} tabIndex={-1}>{current.kind === "business" ? current.venueName : current.tenantName}</h1><p className="mt-sm text-control text-ink-soft">What do you need to do?</p></section>
    <nav aria-label="What you can do here" className="grid gap-sm sm:grid-cols-2">{actions.map((action, index) => { const Icon = action.path === "/pilot/service" ? Wine : action.path === "/pilot/collection" ? Archive : action.path === "/pilot/receiving" ? PackageOpen : action.path === "/pilot/count" ? ListChecks : Compass;
      return <Link key={action.path} href={workspaceHref(action.path, current)} onClick={event => { if (!requestWorkspaceNavigation(workspaceHref(action.path, current))) event.preventDefault(); }} className={`group grid min-h-11 gap-sm rounded-card border p-lg shadow-card transition-colors hover:border-mark/50 focus-ring ${index === 0 ? "border-rule-strong bg-surface-raised" : "border-rule bg-surface"}`}><Icon size={24} strokeWidth={1.75} aria-hidden="true" /><span className="font-serif text-subheading">{action.label}</span><span className="text-control text-ink-soft">{action.description}</span></Link>;
    })}</nav>
    <RecoveryOverview key={workspaceKey(current)} context={current} />
    <div className="flex flex-wrap gap-sm"><Link className="inline-flex min-h-11 items-center rounded-pill border border-edge px-md text-control focus-ring" href={workspaceHref("/pilot/start", current)} onClick={event => { if (!requestWorkspaceNavigation(workspaceHref("/pilot/start", current))) event.preventDefault(); }}>Change what opens first</Link>{contexts.length > 1 && <PressButton onClick={() => choose(contexts.find(context => workspaceKey(context) !== workspaceKey(current))!)}>Switch venue</PressButton>}<PressButton disabled={submitting} onClick={signOut}>Sign out</PressButton></div>
    {contexts.length > 2 && <div className="grid gap-sm"><p className="text-control text-ink-soft">Your other venues and collections</p>{contexts.filter(context => workspaceKey(context) !== workspaceKey(current)).map(context => <PressButton key={workspaceKey(context)} onClick={() => choose(context)}>{context.kind === "business" ? `${context.venueName} · ${context.tenantName}` : `${context.tenantName} · Personal`}</PressButton>)}</div>}
  </div>;
}
