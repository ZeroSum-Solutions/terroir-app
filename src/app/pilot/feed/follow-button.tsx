import type { ComponentType } from "react";
import type { ItemKind } from "@/domains/pilot/safety/port";

export type FollowButtonProps = {
  /** The producer's page. A person has a button of their own in `../people/follow-person`, and a wine is watched from its story. */
  target: { kind: Extract<ItemKind, "producer_page">; id: string };
  /** What the page's own answer said about the reader, or null when it doesn't say: then the button asks. */
  state: "no" | "requested" | "yes" | null;
  /** The signed-in account the page was read for, or null for a visitor. */
  accountId: string | null;
  /** Called once a change is saved. */
  onChanged?: () => void;
};

/** Follows a producer. Shows nothing until this lane builds it. */
export const FollowButton: ComponentType<FollowButtonProps> = () => null;
