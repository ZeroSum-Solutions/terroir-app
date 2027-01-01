import type { DemoStep } from "@/lib/pilot/demo";
import { demoWine } from "../wines/demo";
import type { ReviewsCommand } from "./port";

const review = (wine: Parameters<typeof demoWine>[1], halfStars: number, text: string): DemoStep<ReviewsCommand>["command"] => (soFar) =>
  ({ kind: "write_review", ...demoWine(soFar, wine), halfStars, text, audience: "everyone" });

export const demo: DemoStep<ReviewsCommand>[] = [
  { name: "mira_on_hill_red", by: "mira", command: review("hill_red", 9, "Dark fruit and pepper, and better after a while in the glass.") },
  { name: "joss_on_hill_red", by: "joss", command: review("hill_red", 7, "Good with a stew. I would wait a year or two.") },
  { name: "otto_on_hill_red", by: "otto", command: review("hill_red", 8, "Firm at first, then soft.") },
  { name: "ines_on_lantern_white", by: "ines", command: review("lantern_white", 8, "Lime, and a little sweet.") },
  { name: "joss_saw_hill_red", by: "joss", command: (soFar) => ({ kind: "add_price", ...demoWine(soFar, "hill_red"), price: { amountMinor: "2400", currency: "USD" }, shop: "The Invented Wine Shop", seenOn: "2026-11-14" }) },
  { name: "mira_saw_hill_red", by: "mira", command: (soFar) => ({ kind: "add_price", ...demoWine(soFar, "hill_red"), price: { amountMinor: "2150", currency: "USD" }, shop: "Example Cellars", seenOn: "2026-12-05" }) },
];
