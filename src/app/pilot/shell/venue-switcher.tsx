"use client";

import { ChevronsUpDown } from "lucide-react";
import { SelectField } from "@/components/terroir-ui/select-field";
import { workspaceKey, type WorkspaceContext } from "@/domains/personas/workspace-context";

function names(context: WorkspaceContext): { name: string; detail: string } {
  return context.kind === "business"
    ? { name: context.venueName, detail: context.tenantName }
    : { name: context.tenantName, detail: "Personal collection" };
}

/**
 * The current venue, readable in full: the name wraps instead of being cut
 * off, with the business underneath. With more than one workspace a native
 * select covers the card, so the system picker, keyboard and screen readers
 * all work unchanged. Labels come only from the session-gated contexts.
 */
export function VenueSwitcher({ contexts, current, onChoose }: {
  contexts: WorkspaceContext[];
  current: WorkspaceContext;
  onChoose: (context: WorkspaceContext) => void;
}) {
  const { name, detail } = names(current);
  const card = (
    <span className="lit-rack-venue-text" aria-hidden={contexts.length > 1 ? "true" : undefined}>
      <span className="lit-rack-venue-name">{name}</span>
      <span className="lit-rack-venue-detail">{detail}</span>
    </span>
  );
  if (contexts.length <= 1) {
    return <div className="lit-rack-venue" data-single="true"><span className="sr-only">Current workspace: </span>{card}</div>;
  }
  return (
    <label className="lit-rack-venue">
      {card}
      <ChevronsUpDown className="lit-rack-venue-chevron" size={16} aria-hidden="true" />
      <span className="sr-only">Switch workspace</span>
      <SelectField
        className="lit-rack-venue-select"
        value={workspaceKey(current)}
        onChange={(event) => {
          const next = contexts.find((context) => workspaceKey(context) === event.target.value);
          if (next) onChoose(next);
        }}
      >
        {contexts.map((context) => {
          const option = names(context);
          return <option key={workspaceKey(context)} value={workspaceKey(context)}>{`${option.name} · ${option.detail}`}</option>;
        })}
      </SelectField>
    </label>
  );
}
