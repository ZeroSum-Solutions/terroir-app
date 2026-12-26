import type { ComponentType } from "react";
import type { ReportedItem } from "@/domains/pilot/safety/port";

export type ReportButtonProps = {
  /** What would be reported: its kind and its own id. For a person, `member_profile` and the member id. */
  item: ReportedItem;
  /** The signed-in account the page was read for, or null for a visitor. */
  accountId: string | null;
};

/** Reports any item a reader can see. Shows nothing until this lane builds it. */
export const ReportButton: ComponentType<ReportButtonProps> = () => null;
