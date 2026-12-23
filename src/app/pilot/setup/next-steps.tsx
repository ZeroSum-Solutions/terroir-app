"use client";

import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { workspaceHref, type WorkspaceContext, type WorkspacePath } from "@/domains/personas/workspace-context";
import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { nextStepsPlan } from "./next-steps-plan";
import { PRIMARY_LINK } from "./setup-api";

const ROW_LINK = "flex min-h-11 items-center justify-between gap-sm border-b border-rule px-2xs py-sm text-control text-ink transition-colors hover:text-accent focus-ring motion-reduce:transition-none";

/** Route owners can refuse a transition while they still hold an unsaved draft. A click that opens a new tab leaves nothing. */
export function guarded(href: string) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (!requestWorkspaceNavigation(href)) event.preventDefault();
  };
}

function WorkspaceLink({ path, context, className, children }: { path: WorkspacePath; context: WorkspaceContext; className: string; children: ReactNode }) {
  const href = workspaceHref(path, context);
  return <Link href={href} onClick={guarded(href)} className={className}>{children}</Link>;
}

export function NextSteps({ context, listedWines }: { context: WorkspaceContext; listedWines: number }) {
  const plan = nextStepsPlan(context, listedWines);
  return (
    <div className="grid gap-lg">
      {plan.steps.length > 0 && (
        <ol aria-label="Next steps" className="grid gap-md">
          {plan.steps.map((step, index) => (
            <li key={`${step.path}:${step.title}`} className="rounded-card border border-edge bg-surface p-lg">
              <p className="text-micro uppercase tracking-wide text-accent">Next {index + 1}</p>
              <h3 className="mt-xs font-serif text-subheading">{step.title}</h3>
              <p className="mt-xs text-control text-ink-soft">{step.body}</p>
              {step.path === "/pilot/receiving" && listedWines === 0 ? null : (
                <WorkspaceLink path={step.path} context={context} className={`mt-md ${index === 0 ? PRIMARY_LINK : SECONDARY_LINK}`}>
                  {step.action}
                  <ArrowRight className="size-4 shrink-0" strokeWidth={1.9} aria-hidden="true" />
                </WorkspaceLink>
              )}
            </li>
          ))}
        </ol>
      )}
      <nav aria-label="Everyday views" className="border-t border-rule">
        {plan.floor.map((link) => (
          <WorkspaceLink key={link.path} path={link.path} context={context} className={ROW_LINK}>
            <span>{link.label}</span>
            <ArrowRight className="size-4 shrink-0 text-grey" strokeWidth={1.9} aria-hidden="true" />
          </WorkspaceLink>
        ))}
      </nav>
    </div>
  );
}
