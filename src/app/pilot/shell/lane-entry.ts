import type { ConsumerPage } from "@/domains/personas/consumer-pages";

/**
 * How one lane appears in the consumer navigation. Each lane owns its `entry.ts` and turns `ready`
 * on when its first screen works. Where the entry sits is decided in `consumer-tabs.ts`.
 */
export type LaneEntry = {
  /** The page the link opens. Pages below it count as the same place. */
  path: ConsumerPage | "/pilot/collection";
  label: string;
  ready: boolean;
  /** Other pages that belong to this place but are not below `path`. */
  also?: readonly ConsumerPage[];
};
