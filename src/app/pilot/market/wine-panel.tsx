"use client";

import type { WinePanelProps } from "../shell/wine-panels";
import { PanelListings } from "./panel-listings";

/** Members' listings of this wine. Market is for members, so a visitor sees nothing here. */
export function WinePanel({ wineId, accountId }: WinePanelProps) {
  return accountId === null ? null : <PanelListings of={{ wineId }} title="Offered by members" accountId={accountId} />;
}
