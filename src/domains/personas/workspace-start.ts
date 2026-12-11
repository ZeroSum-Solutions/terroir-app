import type { PersonaPreference } from "./preferences";
import type { WorkspaceContext, WorkspacePath } from "./workspace-context";

export function preferredWorkspace(preference: PersonaPreference, context: WorkspaceContext): { path: WorkspacePath; notice?: string } {
  if (preference.mode === "discovery") return { path: "/pilot/discovery" };
  if (preference.mode === "collector" && context.kind === "personal" && context.capabilities.collection) return { path: "/pilot/collection" };
  if (preference.mode === "service" && context.kind === "business") {
    if (preference.goal === "reconcile" && context.capabilities.count) return { path: "/pilot/count" };
    if (preference.goal !== "reconcile" && context.capabilities.service) return { path: "/pilot/service" };
  }
  return { path: "/pilot/discovery", notice: "Your preference is saved. This workspace does not have access to that task. Choose another authenticated workspace or explore the wines available here." };
}
