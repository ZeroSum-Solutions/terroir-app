import type { ComponentType } from "react";

export type BlockButtonProps = {
  /** The other person's public member id. */
  memberId: string;
  /** The signed-in account the page was read for, or null for a visitor. */
  accountId: string | null;
  /** Called once the block is saved, so the screen can drop what the reader no longer sees. */
  onBlocked?: () => void;
};

/** Blocks a person, both ways. Shows nothing until this lane builds it. */
export const BlockButton: ComponentType<BlockButtonProps> = () => null;
