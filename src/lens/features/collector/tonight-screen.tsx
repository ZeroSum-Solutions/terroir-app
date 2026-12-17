"use client";

import { composeToday } from "@/lens/core/compose";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { CardRenderer } from "@/lens/ui/card-renderer";

export function TonightScreen() {
  const { state, now } = useDemoStore();
  const cards = composeToday(state, "collector", now);
  const pick = cards.find((card) => card.kind === "pick");
  const soon = cards.find((card) => card.kind === "drink-soon");
  return (
    <section className="grid min-w-0 gap-md">
      <h1 className="font-display text-heading-sm">Tonight</h1>
      {pick ? <CardRenderer card={pick} /> : (
        <p className="text-body text-ink-soft">No bottles are in their drinking window tonight.</p>
      )}
      {soon && <CardRenderer card={soon} />}
    </section>
  );
}
