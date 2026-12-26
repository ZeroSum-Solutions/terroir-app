"use client";

import type { ComponentType } from "react";
import { WinePanel as Bottles } from "../bottles/wine-panel";
import { WinePanel as Clubs } from "../clubs/wine-panel";
import { WinePanel as Feed } from "../feed/wine-panel";
import { WinePanel as Inbox } from "../inbox/wine-panel";
import { WinePanel as Learn } from "../learn/wine-panel";
import { WinePanel as Market } from "../market/wine-panel";
import { WinePanel as Producers } from "../producers/wine-panel";
import { WinePanel as Reviews } from "../reviews/wine-panel";
import { WinePanel as Story } from "../story/wine-panel";
import { PanelBoundary } from "./panel-boundary";

/** What every panel on a wine page is told. Ids only: a panel reads its own lane's API, which decides what this reader may see. */
export type WinePanelProps = {
  /** The wine page's stable id. */
  wineId: string;
  /** The chosen vintage, or null while the page shows the wine as a whole. */
  editionId: string | null;
  /** The signed-in account the page was read for, or null for a visitor. It never says who may see something. */
  accountId: string | null;
};

/** The order on the page. A lane fills its own `wine-panel.tsx` and never edits this list or the page. */
const PANELS: [name: string, Panel: ComponentType<WinePanelProps>][] = [
  ["Reviews", Reviews], ["Story", Story], ["Posts", Feed], ["Your bottles", Bottles], ["Listings", Market], ["Tastings", Clubs], ["Producer", Producers], ["Lessons", Learn], ["Sharing", Inbox],
];

/**
 * Everything the other lanes add to a wine page. The page renders it once, below its own facts. Another wine or another
 * account starts each panel afresh; another vintage doesn't, so words being written in a panel stay.
 */
export function WinePanels(props: WinePanelProps) {
  const { wineId, editionId, accountId } = props;
  return PANELS.map(([name, Panel]) => (
    <PanelBoundary key={name} name={name} subject={`${wineId}:${editionId}:${accountId}`}><Panel key={`${wineId}:${accountId}`} {...props} /></PanelBoundary>
  ));
}
