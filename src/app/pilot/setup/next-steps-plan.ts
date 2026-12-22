import type { WorkspaceContext, WorkspacePath } from "@/domains/personas/workspace-context";

/**
 * What to do after setup. Ported from the capability-gated setup guide on the unmerged get-started branch:
 * the guide lists only destinations this workspace's capabilities already allow, and each destination still
 * checks the request itself. This plan grants nothing.
 */
export type NextLink = { path: WorkspacePath; label: string };
export type NextStep = NextLink & { title: string; body: string; action: string };
export type NextStepsPlan = { steps: NextStep[]; floor: NextLink[] };

export function nextStepsPlan(context: WorkspaceContext, listedWines: number): NextStepsPlan {
  const { receive, correct, service, count } = context.capabilities;
  const steps: NextStep[] = [];
  if (receive) {
    steps.push({
      path: "/pilot/receiving",
      title: "Receive your first delivery",
      body: listedWines > 0
        ? "Enter the bottles from the invoice by hand or paste the whole list. You check every line before anything is saved."
        : "Add at least one wine to your list first. Receiving only takes wines that are on the list.",
      action: "Receive your first delivery",
      label: "Receive a delivery",
    });
  } else if (correct) {
    steps.push({ path: "/pilot/receiving", title: "Check received stock", body: "Fix a delivery that was entered wrongly.", action: "Open receiving", label: "Check received stock" });
  }
  if (service) {
    steps.push({
      path: "/pilot/service",
      title: "Put each bottle in its place",
      body: "Move sealed bottles into the rooms you just named, so everyone knows where to find them.",
      action: "Open your rooms",
      label: "Move bottles between rooms",
    });
  }
  if (count) {
    steps.push({
      path: "/pilot/count",
      title: "Count what is on the shelves",
      body: "Walk each room, record what you find, then check the count before you send it.",
      action: "Start a count",
      label: "Count the bottles",
    });
  }
  const floor: NextLink[] = [{ path: "/pilot/today", label: "See what needs a person today" }];
  if (service) floor.push({ path: "/pilot/service", label: "Find a bottle, open it and record a pour" });
  floor.push({ path: "/pilot/discovery", label: "Browse the wine available here" });
  return { steps, floor };
}
