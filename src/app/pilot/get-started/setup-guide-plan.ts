import { workspaceHref, type WorkspaceContext, type WorkspacePath } from "@/domains/personas/workspace-context";

export type GuideLink = { path: WorkspacePath; label: string };
export type GuideStep = GuideLink & { title: string; body: string; action: string };
export type SetupGuideVariant = "manage" | "service" | "personal";
export type SetupGuidePlan = {
  variant: SetupGuideVariant;
  heading: string;
  line: string;
  steps: GuideStep[];
  floor: GuideLink[];
  notes: string[];
};

/** This guide carries the same workspace query as every other pilot view. */
export function guideHref(context: WorkspaceContext): string {
  return `/pilot/get-started?${workspaceHref("/pilot/start", context).split("?")[1]}`;
}

const DISCOVERY: GuideLink = { path: "/pilot/discovery", label: "Browse the wine available here" };
const PERSONALIZE: GuideLink = { path: "/pilot/start", label: "Personalize this workspace" };
/** Place rights are separate grants from service; the workspace capabilities do not carry them. */
const PLACE_ACCESS = "Creating places and moving sealed bottles each need place access, which is assigned separately from service. Ask the person who manages this venue if Service says it is not assigned to you.";
const SAVE_NOTE = "Check that each save is confirmed before you move on. Changes need a connection to reach your records.";

/**
 * The guide only lists destinations the workspace capabilities already allow.
 * Each destination still authorizes the request itself; this plan grants nothing.
 */
export function setupGuidePlan(context: WorkspaceContext): SetupGuidePlan {
  if (context.kind === "personal") return personalPlan(context);
  const { receive, correct, service, count } = context.capabilities;
  const manage = receive || correct || count;
  if (!manage) return servicePlan(context);

  const steps: GuideStep[] = [];
  if (receive) {
    steps.push({
      path: "/pilot/receiving",
      title: "Bring in your stock",
      body: "Receiving reviews a delivery entered by hand or pasted as CSV, row by row, before it is saved. Invoice and label reading is not configured, so read the paper invoice or label and enter what it says.",
      action: "Open Receiving",
      label: "Receive a delivery",
    });
  } else if (correct) {
    steps.push({
      path: "/pilot/receiving",
      title: "Review received stock",
      body: "Receiving keeps a history of saved deliveries. Correct a received line there when a delivery was recorded wrongly.",
      action: "Open Receiving",
      label: "Review received stock",
    });
  }
  if (service) {
    steps.push({
      path: "/pilot/service",
      title: "Put each bottle in its place",
      body: `Rooms and bins are kept in Service. Create the places that match your shelves, fridges and cellar, then move sealed bottles into them. ${PLACE_ACCESS}`,
      action: "Open places in Service",
      label: "Set up rooms and bins",
    });
  }
  if (count) {
    steps.push({
      path: "/pilot/count",
      title: "Count what is on the shelves",
      body: "Count is a physical count of the bottles in your places against a cutoff you choose. Walk each place, record what you find, then review the count before you submit it.",
      action: "Start a count",
      label: "Count the bottles in your places",
    });
  }

  const floor: GuideLink[] = [];
  if (service) floor.push({ path: "/pilot/service", label: "Find the exact bottle, open it, pour and record service" });
  floor.push(DISCOVERY, PERSONALIZE);

  const notes = service
    ? ["Match the producer, vintage and bottle size of the exact bottle before you record a pour.", SAVE_NOTE]
    : ["Pours are recorded from Service, which this workspace does not include.", `Rooms and bins are kept in Service as well. ${PLACE_ACCESS}`, SAVE_NOTE];

  return {
    variant: "manage",
    heading: service ? "Get ready for service" : `Set up ${context.venueName}`,
    line: `Start with the stock you have at ${context.venueName}. Work through these steps at your own pace.`,
    steps,
    floor,
    notes,
  };
}

function servicePlan(context: Extract<WorkspaceContext, { kind: "business" }>): SetupGuidePlan {
  const { service } = context.capabilities;
  const floor: GuideLink[] = [];
  if (service) floor.push({ path: "/pilot/service", label: "Find the exact bottle, open it, pour and record service" });
  floor.push(DISCOVERY, PERSONALIZE);
  return {
    variant: "service",
    heading: service ? "Your guide to service" : `Your guide to ${context.venueName}`,
    line: service
      ? `Find the exact bottle, open it and record each pour at ${context.venueName} from your phone.`
      : "This workspace does not include receiving, service or counts yet. You can still explore the wine that is available.",
    steps: [],
    floor,
    notes: service
      ? ["Match the producer, vintage and bottle size of the exact bottle before you record a pour.", SAVE_NOTE]
      : ["Ask the person who manages this venue for the access you need."],
  };
}

function personalPlan(context: Extract<WorkspaceContext, { kind: "personal" }>): SetupGuidePlan {
  const { collection } = context.capabilities;
  const steps: GuideStep[] = [];
  if (collection) {
    steps.push({
      path: "/pilot/collection",
      title: "Record the bottles you own",
      body: "Your collection lists each bottle you own and the place it is kept. Add the bottles you hold, create places and move sealed bottles between them as your cellar changes.",
      action: "Open your collection",
      label: "Open your collection",
    });
  }
  steps.push({
    path: "/pilot/start",
    title: "Make this workspace yours",
    body: "Tell Terroir how you use your wine so the views you need most come first.",
    action: "Personalize",
    label: "Personalize this workspace",
  });
  return {
    variant: "personal",
    heading: collection ? "Your collection guide" : `Your guide to ${context.tenantName}`,
    line: collection
      ? "Keep track of the bottles you own and find the right one to open."
      : "This workspace does not include your collection yet. You can still browse the wine that is available.",
    steps,
    floor: [DISCOVERY],
    notes: collection
      ? ["Receiving, service and counts belong to venue workspaces. A private collection keeps its own record of bottles and places."]
      : ["Your collection is not available in this workspace yet.", "Receiving, service and counts belong to venue workspaces."],
  };
}
