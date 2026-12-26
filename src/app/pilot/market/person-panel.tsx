"use client";

import type { PersonPanelProps } from "../shell/person-panels";
import { PanelListings } from "./panel-listings";

/** This person's listings. Market is for members, so a visitor sees nothing here. */
export function PersonPanel({ memberId, isMe, accountId }: PersonPanelProps) {
  return accountId === null ? null : <PanelListings of={{ sellerId: memberId }} title={isMe ? "What you offer" : "What they offer"} accountId={accountId} />;
}
