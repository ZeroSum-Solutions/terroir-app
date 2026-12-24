import type { PersonaPreference } from "./preferences";
import { preferredWorkspace } from "./workspace-start";
import type { WorkspaceContext, WorkspacePath } from "./workspace-context";

export type HomeAction = { path: WorkspacePath; label: string };
/** Preferences order authenticated destinations; they never create capabilities. */
export function homeActions(context: WorkspaceContext, preference: PersonaPreference | null): HomeAction[] {
  const actions: HomeAction[] = [];
  if (context.kind === "personal" && context.capabilities.collection) actions.push({ path: "/pilot/collection", label: "Open collection" });
  if (context.kind === "business") {
    if (context.capabilities.service) actions.push({ path: "/pilot/service", label: "Serve wine" });
    if (context.capabilities.receive || context.capabilities.correct) actions.push({ path: "/pilot/receiving", label: context.capabilities.receive ? "Receive stock" : "Correct receipts" });
    if (context.capabilities.count) actions.push({ path: "/pilot/count", label: "Count stock" });
  }
  actions.push({ path: "/pilot/discovery", label: "Find a wine" });
  const preferred = preference ? preferredWorkspace(preference, context).path : actions[0].path;
  return [...actions.filter(a => a.path === preferred), ...actions.filter(a => a.path !== preferred)];
}
