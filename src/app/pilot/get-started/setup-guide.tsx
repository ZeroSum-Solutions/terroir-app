"use client";

import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { workspaceHref, type WorkspaceContext, type WorkspacePath } from "@/domains/personas/workspace-context";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { setupGuidePlan } from "./setup-guide-plan";

const PRIMARY_LINK = "mt-md inline-flex min-h-11 items-center gap-sm rounded-pill border border-edge bg-primary px-md text-control text-seal-ink hover:bg-primary-hover focus-ring";
const ROW_LINK = "flex min-h-11 items-center justify-between gap-sm border-b border-rule px-2xs py-sm text-control text-ink transition-colors hover:text-accent focus-ring motion-reduce:transition-none";

/** Route owners can refuse a transition while they still hold an unsaved draft. */
function guardedNavigation(href: string) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (!requestWorkspaceNavigation(href)) event.preventDefault();
  };
}

function WorkspaceLink({ path, context, className, children }: { path: WorkspacePath; context: WorkspaceContext; className: string; children: ReactNode }) {
  const href = workspaceHref(path, context);
  return <Link href={href} onClick={guardedNavigation(href)} className={className}>{children}</Link>;
}

export function SetupGuide({ context }: { context: WorkspaceContext }) {
  const plan = setupGuidePlan(context);
  const scope = context.kind === "business" ? `${context.venueName} · ${context.tenantName}` : `${context.tenantName} · Private collection`;
  return (
    <div className="grid gap-xl">
      <header className="grid gap-xs">
        <p className="text-caption uppercase tracking-wide text-ink-soft break-words">{scope}</p>
        <h1 className="font-serif text-heading-sm break-words">{plan.heading}</h1>
        <p className="text-control text-ink-soft">{plan.line}</p>
      </header>

      {plan.steps.length > 0 && (
        <ol aria-label="Setup steps" className="grid gap-md">
          {plan.steps.map((step, index) => (
            <li key={`${step.path}:${step.title}`} className="rounded-card border border-edge bg-surface p-lg">
              <p className="text-micro uppercase tracking-wide text-accent">Step {index + 1}</p>
              <h2 className="mt-xs font-serif text-subheading">{step.title}</h2>
              <p className="mt-xs text-control text-ink-soft">{step.body}</p>
              <WorkspaceLink path={step.path} context={context} className={PRIMARY_LINK}>
                {step.action}
                <ArrowRight className="size-4 shrink-0" strokeWidth={1.9} aria-hidden="true" />
              </WorkspaceLink>
            </li>
          ))}
        </ol>
      )}

      <section aria-labelledby="setup-guide-floor" className="grid gap-sm">
        <h2 id="setup-guide-floor" className="font-serif text-subheading">{plan.variant === "personal" ? "Everyday" : "On the floor"}</h2>
        <nav aria-label={plan.variant === "personal" ? "Everyday views" : "Views for the floor"} className="border-t border-rule">
          {plan.floor.map((link) => (
            <WorkspaceLink key={link.path} path={link.path} context={context} className={ROW_LINK}>
              <span>{link.label}</span>
              <ArrowRight className="size-4 shrink-0 text-grey" strokeWidth={1.9} aria-hidden="true" />
            </WorkspaceLink>
          ))}
        </nav>
      </section>

      {plan.notes.length > 0 && (
        <div className="grid gap-sm">
          {plan.notes.map((note) => <p key={note} className="text-control text-ink-soft">{note}</p>)}
        </div>
      )}
    </div>
  );
}
