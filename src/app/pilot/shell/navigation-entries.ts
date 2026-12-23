import type { LucideIcon } from "lucide-react";
import { Archive, BookOpen, Compass, ListChecks, PackageOpen, ShoppingCart, SlidersHorizontal, Store, Sun, Users, Wine } from "lucide-react";
import { workspaceHref, type WorkspaceContext, type WorkspacePath } from "@/domains/personas/workspace-context";

/** One link in the workspace navigation. `pathname` marks the current page. */
export type NavigationEntry = { pathname: string; href: string; label: string; Icon: LucideIcon };

const ICONS: Record<string, LucideIcon> = {
  "/pilot/today": Sun, "/pilot/service": Wine, "/pilot/receiving": PackageOpen,
  "/pilot/count": ListChecks, "/pilot/collection": Archive, "/pilot/discovery": Compass,
  "/pilot/setup": Store, "/pilot/setup/venue": SlidersHorizontal, "/pilot/team": Users, "/pilot/purchasing": ShoppingCart,
  "/pilot/list": BookOpen,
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

/** Running the business rather than the shift, under "Manage" in the settings menu. Purchasing and the wine list are for everyone at a venue; the rest only for its owner. */
export function manageEntries(context: WorkspaceContext): NavigationEntry[] {
  if (context.kind !== "business") return [];
  return [
    entry("/pilot/purchasing", "Purchasing", context),
    entry("/pilot/list", "Wine list", context),
    ...(context.owner ? [entry("/pilot/setup", "Set up", context), entry("/pilot/setup/venue", "Venue settings", context), entry("/pilot/team", "Team", context)] : []),
  ];
}
