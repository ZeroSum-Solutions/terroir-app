"use client";

import { ChevronsUpDown } from "lucide-react";
import { workspaceKey, type WorkspaceContext } from "@/domains/personas/workspace-context";

export function workspaceNames(context: WorkspaceContext): { name: string; detail: string } {
  return context.kind === "business"
    ? { name: context.venueName, detail: context.tenantName }
    : { name: context.tenantName, detail: "Personal collection" };
}

/**
 * The current venue, with the business underneath. On a phone a long name wraps
 * to two lines; the settings menu says it in full. With more than one workspace a native
 * select covers the card, so the system picker, keyboard and screen readers
 * all work unchanged. Labels come only from the session-gated contexts.
 */
export function VenueSwitcher({ contexts, current, onChoose }: {
  contexts: WorkspaceContext[];
  current: WorkspaceContext;
  onChoose: (context: WorkspaceContext) => void;
}) {
  const { name, detail } = workspaceNames(current);
  const card = (
    <span className="shell-venue-text" aria-hidden={contexts.length > 1 ? "true" : undefined}>
      <span className="shell-venue-name">{name}</span>
      <span className="shell-venue-detail">{detail}</span>
    </span>
  );
  if (contexts.length <= 1) {
    return <div className="shell-venue" data-single="true"><span className="sr-only">Current workspace: </span>{card}</div>;
  }
  return (
    <label className="shell-venue">
      {card}
      <ChevronsUpDown className="shell-venue-chevron" size={16} aria-hidden="true" />
      <span className="sr-only">Switch workspace</span>
      <select
        className="shell-venue-select"
        value={workspaceKey(current)}
        onChange={(event) => {
          const next = contexts.find((context) => workspaceKey(context) === event.target.value);
          if (next) onChoose(next);
        }}
      >
        {contexts.map((context) => {
          const option = workspaceNames(context);
          return <option key={workspaceKey(context)} value={workspaceKey(context)}>{`${option.name} · ${option.detail}`}</option>;
        })}
      </select>
    </label>
  );
}
