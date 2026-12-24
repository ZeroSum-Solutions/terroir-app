import { defaultPreference, type PersonaPreference } from "./preferences";
import type { WorkspaceContext, WorkspacePath } from "./workspace-context";

/** A saved goal lasts only while the person can still use it here. */
export function usablePreference(preference: PersonaPreference, context: WorkspaceContext): PersonaPreference {
  const { goal } = preference, may = context.capabilities;
  if (goal === "reconcile" ? may.count : goal !== "pour" || may.service) return preference;
  return { ...preference, goal: defaultPreference(preference.mode).goal };
}

/** Where a preference opens. Work with wine opens what the person may do here: Service, then Receive, then Count, else Today. */
export function preferredWorkspace(preference: PersonaPreference, context: WorkspaceContext): { path: WorkspacePath; notice?: string } {
  if (preference.mode === "discovery") return { path: "/pilot/discovery" };
  if (preference.mode === "collector" && context.kind === "personal" && context.capabilities.collection) return { path: "/pilot/collection" };
  if (preference.mode === "service" && context.kind === "business") {
    const may = context.capabilities;
    if (preference.goal === "reconcile" && may.count) return { path: "/pilot/count" };
    if (may.service) return { path: "/pilot/service" };
    if (may.receive || may.correct) return { path: "/pilot/receiving" };
    return { path: may.count ? "/pilot/count" : "/pilot/today" };
  }
  return { path: "/pilot/discovery", notice: "You can’t open that in this workspace. Choose another one from the menu, or look up the wines here." };
}
