"use client";

import Link from "@/lens/navigation";
import { cellarLocation, collectorFixture } from "@/lens/core/fixtures";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { WineThumb } from "@/lens/ui/kit";

const samples = collectorFixture().bottles;

export function ActivityScreen() {
  const { state } = useDemoStore();
  const entries = state.log.filter((entry) => entry.kind === "serve" || entry.kind === "add").reverse();
  return (
    <section className="grid min-w-0 gap-md">
      <h1 className="font-display text-heading-sm">Cellar activity</h1>
      {entries.length ? (
        <ol className="card-surface rounded-card px-md">
          {entries.map((entry) => {
            const bottle = entry.cellarBottle ?? samples.find((row) => row.bottleId === entry.ref);
            const date = new Date(entry.at);
            return (
              <li key={entry.operationId} className="flex items-center gap-sm border-b border-rule py-sm last:border-b-0">
                {bottle && <WineThumb wineId={bottle.wineId} label={entry.summary} />}
                <div className="grid min-w-0 gap-3xs">
                  <p className="text-caption font-semibold text-ink-soft">{entry.undone ? "Undone" : entry.kind === "add" ? "Added" : "Served"}</p>
                  <p className="font-display text-body-lg">{entry.summary.replace(/^(Served|Added) /, "")}</p>
                  {bottle && <p className="text-body-sm text-mark">{cellarLocation(bottle)}</p>}
                  <time className="font-figure text-body-sm text-ink-soft" dateTime={date.toISOString()}>
                    {date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}
                  </time>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="card-surface grid gap-sm rounded-card p-md">
          <p className="text-body text-ink-soft">Bottles you add or serve will appear here.</p>
          <Link href="/collector/cellar" className="flex min-h-11 items-center justify-center rounded-pill btn-ink focus-ring">Browse cellar</Link>
        </div>
      )}
    </section>
  );
}
