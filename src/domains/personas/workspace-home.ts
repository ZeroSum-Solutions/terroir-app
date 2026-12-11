import type { PersonaPreference } from "./preferences";
import { preferredWorkspace } from "./workspace-start";
import type { WorkspaceContext, WorkspacePath } from "./workspace-context";

export type HomeAction = { path: WorkspacePath; label: string; description: string };
/** Preferences order authenticated destinations; they never create capabilities. */
export function homeActions(context: WorkspaceContext, preference: PersonaPreference | null): HomeAction[] {
  const actions: HomeAction[] = [];
  if (context.kind === "personal" && context.capabilities.collection) actions.push({ path: "/pilot/collection", label: "Open collection", description: "Find your bottles and their confirmed places." });
  if (context.kind === "business") {
    if (context.capabilities.service) actions.push({ path: "/pilot/service", label: "Find and serve wine", description: "Find an exact bottle and record physical service." });
    if (context.capabilities.receive || context.capabilities.correct) actions.push({ path: "/pilot/receiving", label: "Receive and review stock", description: "Review incoming bottles and retained receipts." });
    if (context.capabilities.count) actions.push({ path: "/pilot/count", label: "Count and reconcile", description: "Review a cutoff, physical counts and POS observations." });
  }
  actions.push({ path: "/pilot/discovery", label: "Discover available wines", description: "Explore authorized stock for a meal or occasion." });
  const preferred = preference ? preferredWorkspace(preference, context).path : actions[0].path;
  return [...actions.filter(a => a.path === preferred), ...actions.filter(a => a.path !== preferred)];
}
