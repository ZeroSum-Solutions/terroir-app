"use client";

import type { ComponentType } from "react";
import { PersonPanel as Clubs } from "../clubs/person-panel";
import { PersonPanel as Feed } from "../feed/person-panel";
import { PersonPanel as Inbox } from "../inbox/person-panel";
import { PersonPanel as Market } from "../market/person-panel";
import { PersonPanel as Reviews } from "../reviews/person-panel";
import { PanelBoundary } from "./panel-boundary";

/** What every panel on a person's page is told. Ids only: a panel reads its own lane's API, which decides what this reader may see. */
export type PersonPanelProps = {
  /** The person's public member id. */
  memberId: string;
  /** True on the reader's own page. */
  isMe: boolean;
  /** The signed-in account the page was read for, or null for a visitor. It never says who may see something. */
  accountId: string | null;
};

/** The order on the page. A lane fills its own `person-panel.tsx` and never edits this list or the page. */
const PANELS: [name: string, Panel: ComponentType<PersonPanelProps>][] = [
  ["Posts", Feed], ["Reviews", Reviews], ["Clubs", Clubs], ["Listings", Market], ["Messages", Inbox],
];

/**
 * Everything the other lanes add to a person's page. The page renders it only for a reader who may see the full profile.
 * Another person or another account starts each panel afresh.
 */
export function PersonPanels(props: PersonPanelProps) {
  const subject = `${props.memberId}:${props.accountId}`;
  return PANELS.map(([name, Panel]) => <PanelBoundary key={name} name={name} subject={subject}><Panel key={subject} {...props} /></PanelBoundary>);
}
