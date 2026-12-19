import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { workspaceHref } from "@/domains/personas/workspace-context";
import { cleanup, click, mount } from "@/test/render";
import { SetupGuide } from "./setup-guide";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
type Caps = WorkspaceContext["capabilities"];
const none: Caps = { receive: false, correct: false, service: false, count: false, collection: false };
const business = (capabilities: Partial<Caps>): WorkspaceContext => ({ kind: "business", tenantId: id(11), tenantName: "Sample Group", venueId: id(12), venueName: "Sample Venue", capabilities: { ...none, ...capabilities } });
const personal = (capabilities: Partial<Caps>): WorkspaceContext => ({ kind: "personal", tenantId: id(13), tenantName: "Sample Collector", venueId: null, capabilities: { ...none, ...capabilities } });

const hrefs = (container: Element) => [...container.querySelectorAll("a")].map((link) => link.getAttribute("href") ?? "");
const stops: (() => void)[] = [];
afterEach(async () => { for (const stop of stops.splice(0)) stop(); await cleanup(); });

/** Record whether the guide prevented the click, then stop happy-dom from following the link. */
function watchClicks(): boolean[] {
  const seen: boolean[] = [];
  const listener = (event: Event) => { seen.push(event.defaultPrevented); event.preventDefault(); };
  window.addEventListener("click", listener);
  stops.push(() => window.removeEventListener("click", listener));
  return seen;
}

const cases: { name: string; context: WorkspaceContext; present: string[]; absent: string[]; steps: number }[] = [
  { name: "service only", context: business({ service: true }), present: ["/pilot/service", "/pilot/discovery", "/pilot/start"], absent: ["/pilot/receiving", "/pilot/count", "/pilot/collection"], steps: 0 },
  { name: "receive and count", context: business({ receive: true, count: true }), present: ["/pilot/receiving", "/pilot/count", "/pilot/discovery", "/pilot/start"], absent: ["/pilot/service", "/pilot/collection"], steps: 2 },
  { name: "everything", context: business({ receive: true, correct: true, service: true, count: true, collection: true }), present: ["/pilot/receiving", "/pilot/service", "/pilot/count", "/pilot/discovery", "/pilot/start"], absent: ["/pilot/collection"], steps: 3 },
  { name: "nothing", context: business({}), present: ["/pilot/discovery", "/pilot/start"], absent: ["/pilot/receiving", "/pilot/service", "/pilot/count", "/pilot/collection"], steps: 0 },
  { name: "personal", context: personal({ collection: true }), present: ["/pilot/collection", "/pilot/discovery", "/pilot/start"], absent: ["/pilot/receiving", "/pilot/service", "/pilot/count"], steps: 2 },
];

describe("SetupGuide", () => {
  it.each(cases)("renders only the destinations this workspace allows: $name", async ({ context, present, absent, steps }) => {
    const container = await mount(<SetupGuide context={context} />);
    const links = hrefs(container);
    for (const path of present) expect(links).toContain(workspaceHref(path as Parameters<typeof workspaceHref>[0], context));
    for (const path of absent) expect(links.some((href) => href.startsWith(path))).toBe(false);
    for (const href of links) {
      expect(href).toMatch(/^\/pilot\/(service|receiving|count|collection|discovery|start)\?/);
      expect(href).toContain(context.kind === "business" ? `businessId=${context.tenantId}&venueId=${context.venueId}` : `tenantId=${context.tenantId}`);
      expect(href).not.toMatch(/\/(lists|team|cellar|scan|import|bins|reconcile)/);
    }
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelectorAll("ol > li")).toHaveLength(steps);
    if (steps > 0) expect(container.querySelector("ol li")?.textContent).toContain("Step 1");
    for (const icon of container.querySelectorAll("svg")) expect(icon.getAttribute("aria-hidden")).toBe("true");
  });

  it("shows the venue and an everyday heading for each kind", async () => {
    const venue = await mount(<SetupGuide context={business({ service: true })} />);
    expect(venue.textContent).toContain("Sample Venue · Sample Group");
    expect(venue.querySelector("h2")?.textContent).toBe("On the floor");
    const own = await mount(<SetupGuide context={personal({ collection: true })} />);
    expect(own.textContent).toContain("Sample Collector · Private collection");
    expect([...own.querySelectorAll("h2")].map((heading) => heading.textContent)).toContain("Everyday");
  });

  it("lets every link through when no route owner refuses", async () => {
    const container = await mount(<SetupGuide context={business({ receive: true, service: true, count: true })} />);
    const requested: string[] = [];
    const guard = (event: Event) => { requested.push((event as CustomEvent<{ destination: string }>).detail.destination); };
    window.addEventListener("terroir:workspace-navigation", guard);
    stops.push(() => window.removeEventListener("terroir:workspace-navigation", guard));
    const seen = watchClicks();
    const links = [...container.querySelectorAll("a")];
    for (const link of links) await click(link);
    expect(requested).toEqual(links.map((link) => link.getAttribute("href")));
    expect(seen.every((prevented) => !prevented)).toBe(true);
  });

  it("keeps the reader on the page when a route owner refuses the navigation", async () => {
    const container = await mount(<SetupGuide context={business({ receive: true, service: true })} />);
    const refuse = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", refuse);
    stops.push(() => window.removeEventListener("terroir:workspace-navigation", refuse));
    const seen = watchClicks();
    const links = [...container.querySelectorAll("a")];
    for (const link of links) await click(link);
    expect(seen).toHaveLength(links.length);
    expect(seen.every(Boolean)).toBe(true);
  });
});
