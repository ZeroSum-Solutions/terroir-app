"use client";
import Link from "next/link";
import { useEffect, useState, type RefObject } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { readPreference, type PersonaPreference } from "@/domains/personas/preferences";
import { homeActions } from "@/domains/personas/workspace-home";
import { workspaceHref, workspaceKey, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { RecoveryOverview } from "./recovery-overview";

const TITLE = "font-serif text-[clamp(2.75rem,13vw,4.5rem)] font-extrabold leading-[0.95] tracking-[-0.03em] text-balance break-words text-ink focus-ring";
const LIST = "mt-2xl divide-y divide-rule-strong border-y border-rule-strong";
const ROW = "flex min-h-[76px] w-full items-center break-words py-sm text-left font-serif text-[1.75rem] font-bold leading-[1.05] tracking-tight text-ink transition-transform motion-safe:hover:translate-x-2 focus-ring lg:text-4xl";

/** The place, and what can be done there. Switching place and what opens first live in the header. */
export function WorkspaceHome({ contexts, current, headingRef, submitting, signOut, choose }: { contexts: WorkspaceContext[]; current: WorkspaceContext | null; headingRef: RefObject<HTMLHeadingElement | null>; submitting: boolean; signOut: () => void; choose: (context: WorkspaceContext) => void }) {
  const [preference, setPreference] = useState<PersonaPreference | null>(null);
  useEffect(() => { let value: PersonaPreference | null = null; try { value = readPreference(localStorage); } catch { /* Ordering is optional. */ } queueMicrotask(() => setPreference(value)); }, []);
  const name = (context: WorkspaceContext) => context.kind === "business" ? `${context.venueName} · ${context.tenantName}` : `${context.tenantName} · Personal collection`;
  if (!current) return <section>
    <h1 className={TITLE} ref={headingRef} tabIndex={-1}>Where are you working?</h1>
    <ul aria-label="Your venues and collections" className={LIST}>{contexts.map((context) => <li key={workspaceKey(context)}><button type="button" className={ROW} onClick={() => choose(context)}>{name(context)}</button></li>)}</ul>
    <PressButton className="mt-lg" disabled={submitting} onClick={signOut}>Sign out</PressButton>
  </section>;
  return <div>
    <h1 className={TITLE} ref={headingRef} tabIndex={-1}>{current.kind === "business" ? current.venueName : current.tenantName}</h1>
    {current.kind === "business" ? <p className="mt-sm break-words text-control text-ink-soft">{current.tenantName}</p> : null}
    <nav aria-label="What you can do here" className={LIST}>{homeActions(current, preference).map((action) => {
      const href = workspaceHref(action.path, current);
      return <Link key={action.path} href={href} onClick={(event) => { if (!requestWorkspaceNavigation(href)) event.preventDefault(); }} className={ROW}>{action.label}</Link>;
    })}</nav>
    <div className="mt-xl"><RecoveryOverview key={workspaceKey(current)} context={current} /></div>
    <PressButton className="mt-xl" disabled={submitting} onClick={signOut}>Sign out</PressButton>
  </div>;
}
