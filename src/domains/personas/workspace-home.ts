import type { PersonaPreference } from "./preferences";
import { preferredWorkspace } from "./workspace-start";
import type { WorkspaceContext, WorkspacePath } from "./workspace-context";

export type HomeAction = { path: WorkspacePath; label: string; description: string };
/** Preferences order authenticated destinations; they never create capabilities. */
export function homeActions(context: WorkspaceContext, preference: PersonaPreference | null): HomeAction[] {
  const actions: HomeAction[] = [];
  if (context.kind === "personal" && context.capabilities.collection) actions.push({ path: "/pilot/collection", label: "Open collection", description: "See your bottles and where each one is." });
  if (context.kind === "business") {
    if (context.capabilities.service) actions.push({ path: "/pilot/service", label: "Serve wine", description: "Open a bottle, record a pour, or note waste." });
    if (context.capabilities.receive || context.capabilities.correct) actions.push({ path: "/pilot/receiving", label: "Receive stock", description: "Add a delivery, or check and correct a past one." });
    if (context.capabilities.count) actions.push({ path: "/pilot/count", label: "Count stock", description: "Count what’s on the shelf and compare it with the records." });
  }
  actions.push({ path: "/pilot/discovery", label: "Find a wine", description: "Search what’s in stock for a dish or an occasion." });
  const preferred = preference ? preferredWorkspace(preference, context).path : actions[0].path;
  return [...actions.filter(a => a.path === preferred), ...actions.filter(a => a.path !== preferred)];
}
