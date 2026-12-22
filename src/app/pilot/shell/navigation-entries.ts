import type { LucideIcon } from "lucide-react";
import { Archive, Compass, ListChecks, PackageOpen, Sun, Wine } from "lucide-react";
import { workspaceHref, type WorkspaceContext, type WorkspacePath } from "@/domains/personas/workspace-context";

/** One link in the workspace navigation. `pathname` marks the current page. */
export type NavigationEntry = { pathname: string; href: string; label: string; Icon: LucideIcon };

const ICONS: Record<string, LucideIcon> = {
  "/pilot/today": Sun, "/pilot/service": Wine, "/pilot/receiving": PackageOpen,
  "/pilot/count": ListChecks, "/pilot/collection": Archive, "/pilot/discovery": Compass,
};

function entry(path: WorkspacePath, label: string, context: WorkspaceContext): NavigationEntry {
  return { pathname: path, href: workspaceHref(path, context), label, Icon: ICONS[path] ?? Compass };
}

/** Where a workspace opens when someone switches to it. */
export function firstPath(context: WorkspaceContext): WorkspacePath {
  if (context.kind === "personal") return context.capabilities.collection ? "/pilot/collection" : "/pilot/discovery";
  return "/pilot/today";
}

/** The daily work, in the order a shift uses it. Shown as phone tabs and first in the sidebar. */
export function workEntries(context: WorkspaceContext): NavigationEntry[] {
  if (context.kind === "personal") return [
    ...(context.capabilities.collection ? [entry("/pilot/collection", "Collection", context)] : []),
    entry("/pilot/discovery", "Discover", context),
  ];
  return [
    entry("/pilot/today", "Today", context),
    ...(context.capabilities.service ? [entry("/pilot/service", "Service", context)] : []),
    ...(context.capabilities.receive || context.capabilities.correct ? [entry("/pilot/receiving", "Receive", context)] : []),
    ...(context.capabilities.count ? [entry("/pilot/count", "Count", context)] : []),
    entry("/pilot/discovery", "Discover", context),
  ];
}

/**
 * Extension point for running the business rather than the shift, such as
 * "Set up" and "Team". Return entries here, gated on the context's
 * capabilities, and the shell lists them under "Manage": after the work in
 * the sidebar, and in the settings menu on phones. Register each page in
 * src/lib/pilot/route-policy.ts before returning it. Empty until those pages exist.
 */
export function manageEntries(context: WorkspaceContext): NavigationEntry[] {
  void context;
  return [];
}
