import type { DemoStep } from "@/lib/pilot/demo";
import { demoWine } from "../wines/demo";
import type { StoryCommand } from "./port";

/** Both start to watch before the lesson about Hill Red is published, so Mira's story has something new in it. */
export const demo: DemoStep<StoryCommand>[] = [
  { name: "mira_watches_hill_red", by: "mira", command: (soFar) => ({ kind: "watch", wineId: demoWine(soFar, "hill_red").wineId }) },
  { name: "joss_watches_lantern_white", by: "joss", command: (soFar) => ({ kind: "watch", wineId: demoWine(soFar, "lantern_white").wineId }) },
];
