import type { LucideIcon } from "lucide-react";
import { Archive, BookOpen, Compass, Grape, House, Inbox, UserRound, Users } from "lucide-react";
import { CONSUMER_PAGES } from "@/domains/personas/consumer-pages";
import { selectedWorkspace, workspaceHref, type WorkspaceContext, type WorkspacePath } from "@/domains/personas/workspace-context";
import { LANE_ENTRIES, type LaneEntries } from "./lane-entries";
import type { LaneEntry } from "./lane-entry";
import type { NavigationEntry } from "./navigation-entries";

/** A page that works today. It opens the tab until the tab's first lane is ready, then stays as its last place. */
type Standing = { path: WorkspacePath; tab: string; label: string };
type Tab = { label: string; Icon: LucideIcon; lanes: (keyof LaneEntries)[]; standing?: Standing; needsCollection?: true };

const COLLECTION: Standing = { path: "/pilot/collection", tab: "Collection", label: "Collection" };
const DISCOVERY: Standing = { path: "/pilot/discovery", tab: "Discover", label: "Find a wine" };

const TABS: Tab[] = [
  { label: "Home", Icon: House, lanes: ["feed", "story"] },
  { label: "Cellar", Icon: Archive, lanes: ["bottles", "storage", "label"], standing: COLLECTION, needsCollection: true },
  { label: "Discover", Icon: Compass, lanes: ["wines", "producers", "clubs", "market", "learn"], standing: DISCOVERY },
  { label: "Inbox", Icon: Inbox, lanes: ["inbox"] },
  { label: "Me", Icon: UserRound, lanes: ["people", "safety"] },
];

/** A phone tab, with the places inside it. One place needs no second row. */
export type ConsumerTab = NavigationEntry & { sections: NavigationEntry[] };

/** Home, Cellar, Discover, Inbox and Me. A tab shows once something in it works; until then it is today's link or nothing. */
export function consumerTabs(context: WorkspaceContext, lanes: LaneEntries = LANE_ENTRIES): ConsumerTab[] {
  return TABS.flatMap(({ label: tabLabel, Icon, lanes: names, standing, needsCollection }): ConsumerTab[] => {
    if (needsCollection && !context.capabilities.collection) return [];
    const link = (path: WorkspacePath, text: string, also: readonly string[] = []): NavigationEntry =>
      ({ pathname: path, href: workspaceHref(path, context), label: text, Icon, also });
    const ready = names.map((name) => lanes[name]).filter((lane) => lane.ready);
    if (ready.length === 0) return standing ? [{ ...link(standing.path, standing.tab), sections: [] }] : [];
    const sections = ready.map((lane) => link(lane.path, lane.label, lane.also));
    if (standing && !sections.some((section) => section.pathname === standing.path)) {
      sections.splice(lanes[names[0]].ready ? sections.length : 0, 0, link(standing.path, standing.label));
    }
    return [{ ...sections[0], label: tabLabel, also: sections.flatMap((section) => [section.pathname, ...(section.also ?? [])]), sections }];
  });
}

/** The places beside the open one: the open tab's own row, or nothing when the tab holds one place. */
export function sectionsAt(pathname: string, context: WorkspaceContext | null, lanes: LaneEntries = LANE_ENTRIES): ConsumerTab | null {
  if (context?.kind !== "personal") return null;
  const open = consumerTabs(context, lanes).find((tab) => isCurrent(tab, pathname));
  return open && open.sections.length > 1 ? open : null;
}

/** The places a visitor may look round without an account: the links carry no workspace. */
export function publicEntries(lanes: LaneEntries = LANE_ENTRIES): NavigationEntry[] {
  const places: [LaneEntry, string, LucideIcon][] = [
    [lanes.wines, "Discover", Compass], [lanes.producers, "Producers", Grape], [lanes.clubs, "Clubs", Users], [lanes.learn, "Learn", BookOpen],
  ];
  return places.filter(([lane]) => lane.ready).map(([lane, label, Icon]) => ({ pathname: lane.path, href: lane.path, label, Icon, also: lane.also ?? [] }));
}

/** True on the entry's page. A consumer entry also counts the pages below it and those it names. */
export function isCurrent({ pathname: path, also }: NavigationEntry, pathname: string): boolean {
  if (pathname === path) return true;
  return also !== undefined && [path, ...also].some((place) => pathname === place || pathname.startsWith(`${place}/`));
}

const CONSUMER = new Set<string>(CONSUMER_PAGES);

/**
 * The workspace the shell shows. Someone with a restaurant and a cellar of their own who follows a consumer link that
 * names no workspace is there as themselves. A link that names one, even wrongly, is never answered with another.
 */
export function shownWorkspace(pathname: string, contexts: WorkspaceContext[], params: URLSearchParams): WorkspaceContext | null {
  const named = ["businessId", "venueId", "tenantId"].some((name) => params.has(name));
  if (named || !CONSUMER.has(pathname)) return selectedWorkspace(contexts, params);
  const own = contexts.filter((context) => context.kind === "personal");
  return own.length === 1 ? own[0] : selectedWorkspace(contexts, params);
}
