import type { ComponentType } from "react";
import type { ItemKind } from "@/domains/pilot/safety/port";

export type FollowButtonProps = {
  /** What would be followed: a person by member id, or a wine or producer by page id. */
  target: { kind: Extract<ItemKind, "member_profile" | "wine_page" | "producer_page">; id: string };
  /** What the page's own answer said about the reader, or null when it doesn't say: then the button asks. */
  state: "no" | "requested" | "yes" | null;
  /** The signed-in account the page was read for, or null for a visitor. */
  accountId: string | null;
  /** Called once a change is saved. A person's page may show more or less after it, so it reads itself again. */
  onChanged?: () => void;
};

/** Follows a person, a wine or a producer. Shows nothing until this lane builds it. */
export const FollowButton: ComponentType<FollowButtonProps> = () => null;
