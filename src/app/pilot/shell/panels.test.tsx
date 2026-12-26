import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { act, useEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PersonPanels } from "./person-panels";
import { WinePanels } from "./wine-panels";

/** Every panel says its lane, what it was told and who it was opened for, so these tests hold whatever a lane has built. */
const lane = vi.hoisted(() => ({
  broken: "",
  brokenLeaving: "",
  panel: (name: string) => function LanePanel(props: Record<string, unknown>) {
    const [openedFor] = useState(props.accountId);
    useEffect(() => () => { if (lane.brokenLeaving === name) throw new Error("synthetic fault"); }, []);
    if (lane.broken === name) throw new Error("synthetic fault");
    return `[${name} ${JSON.stringify(props)} opened for ${openedFor}]`;
  },
}));
vi.mock("../bottles/wine-panel", () => ({ WinePanel: lane.panel("bottles") }));
vi.mock("../clubs/wine-panel", () => ({ WinePanel: lane.panel("clubs") }));
vi.mock("../feed/wine-panel", () => ({ WinePanel: lane.panel("feed") }));
vi.mock("../inbox/wine-panel", () => ({ WinePanel: lane.panel("inbox") }));
vi.mock("../learn/wine-panel", () => ({ WinePanel: lane.panel("learn") }));
vi.mock("../market/wine-panel", () => ({ WinePanel: lane.panel("market") }));
vi.mock("../producers/wine-panel", () => ({ WinePanel: lane.panel("producers") }));
vi.mock("../reviews/wine-panel", () => ({ WinePanel: lane.panel("reviews") }));
vi.mock("../story/wine-panel", () => ({ WinePanel: lane.panel("story") }));
vi.mock("../clubs/person-panel", () => ({ PersonPanel: lane.panel("clubs") }));
vi.mock("../feed/person-panel", () => ({ PersonPanel: lane.panel("feed") }));
vi.mock("../inbox/person-panel", () => ({ PersonPanel: lane.panel("inbox") }));
vi.mock("../market/person-panel", () => ({ PersonPanel: lane.panel("market") }));
vi.mock("../reviews/person-panel", () => ({ PersonPanel: lane.panel("reviews") }));

let container: HTMLElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  lane.broken = lane.brokenLeaving = "";
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); vi.restoreAllMocks(); });

async function show(page: ReactNode): Promise<string> {
  await act(async () => root.render(page));
  return container.textContent ?? "";
}
/** The lanes that have a panel file of this name on disk. */
const onDisk = (name: string) => readdirSync(resolve(process.cwd(), "src/app/pilot"), { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(`/${name}`)).map((file) => file.split("/")[0]).sort();
const shown = (text: string) => [...text.matchAll(/\[([a-z]+) /gu)].map((match) => match[1]);

const wine = { wineId: "wine-1", editionId: "edition-1", accountId: "account-1" };
const person = { memberId: "member-1", isMe: false, accountId: "account-1" };

describe("the panels other lanes add to a page", () => {
  it("shows every lane's wine panel once, in order, each with the same ids", async () => {
    const text = await show(<WinePanels {...wine} />);
    expect(shown(text)).toEqual(["reviews", "story", "feed", "bottles", "market", "clubs", "producers", "learn", "inbox"]);
    expect(shown(text).sort()).toEqual(onDisk("wine-panel.tsx"));
    expect(text.split(JSON.stringify(wine))).toHaveLength(9 + 1);
  });

  it("shows every lane's person panel once, in order, each with the same ids", async () => {
    const text = await show(<PersonPanels {...person} />);
    expect(shown(text)).toEqual(["feed", "reviews", "clubs", "market", "inbox"]);
    expect(shown(text).sort()).toEqual(onDisk("person-panel.tsx"));
    expect(text.split(JSON.stringify(person))).toHaveLength(5 + 1);
  });

  it("keeps one lane's fault inside its own panel, and tries again on the next wine, vintage or account", async () => {
    lane.broken = "market";
    const broken = await show(<WinePanels {...wine} />);
    expect(broken).toContain("Listings can’t be shown right now. Reload the page to try again.");
    expect(shown(broken)).toEqual(["reviews", "story", "feed", "bottles", "clubs", "producers", "learn", "inbox"]);
    lane.broken = "";
    expect(shown(await show(<WinePanels {...wine} />))).toHaveLength(8);
    for (const next of [{ wineId: "wine-2" }, { editionId: "edition-2" }, { accountId: null }]) {
      lane.broken = "market";
      expect(shown(await show(<WinePanels {...wine} />))).toHaveLength(8);
      lane.broken = "";
      expect(shown(await show(<WinePanels {...wine} {...next} />)), JSON.stringify(next)).toHaveLength(9);
      await act(async () => root.render(null));
    }
  });

  it("tries again on the next person too", async () => {
    lane.broken = "inbox";
    expect(await show(<PersonPanels {...person} />)).toContain("Messages can’t be shown right now.");
    lane.broken = "";
    expect(shown(await show(<PersonPanels {...person} memberId="member-2" />))).toHaveLength(5);
  });

  it("never carries what a panel holds over to another account, and keeps it on another vintage", async () => {
    await show(<WinePanels {...wine} />);
    expect(await show(<WinePanels {...wine} editionId="edition-2" />)).toContain("opened for account-1");
    expect(await show(<WinePanels {...wine} accountId="account-2" />)).not.toContain("opened for account-1");
    await show(<PersonPanels {...person} />);
    expect(await show(<PersonPanels {...person} accountId="account-2" />)).not.toContain("opened for account-1");
  });

  it("keeps a fault in a panel's clean-up inside that panel", async () => {
    lane.brokenLeaving = "feed";
    await show(<WinePanels {...wine} />);
    expect(shown(await show(<WinePanels {...wine} wineId="wine-2" />))).toEqual(["reviews", "story", "bottles", "market", "clubs", "producers", "learn", "inbox"]);
    lane.brokenLeaving = "";
    await show(<PersonPanels {...person} />);
    lane.brokenLeaving = "feed";
    expect(shown(await show(<PersonPanels {...person} memberId="member-2" />))).toEqual(["reviews", "clubs", "market", "inbox"]);
    lane.brokenLeaving = "";
  });
});
