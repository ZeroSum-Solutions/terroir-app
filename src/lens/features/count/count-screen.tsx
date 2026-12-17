"use client";

import { Minus, Plus } from "lucide-react";
import { countProgress, placeLabel, wineById } from "@/lens/core/selectors";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { Button, WineThumb } from "@/lens/ui/kit";

const timeFormat = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });

type Difference = { slotId: string; label: string; wineId: string | null; name: string; expected: number; counted: number };

function CountDifferences({ differences }: { differences: Difference[] }) {
  return (
    <section aria-labelledby="count-differences" className="card-surface grid gap-xs rounded-card p-sm">
      <h2 id="count-differences" className="font-display text-subheading">
        {differences.length === 0 ? "All counts match the record" : (
          <><span className="font-figure">{differences.length}</span> {differences.length === 1 ? "slot differs" : "slots differ"}</>
        )}
      </h2>
      {differences.length > 0 && (
        <ul className="grid gap-xs">
          {differences.map(({ slotId, label, name, expected, counted }) => {
            const missing = counted < expected;
            return (
              <li key={slotId} className={`look-well grid gap-3xs p-xs text-ink ${missing ? "bg-risk-wash" : ""}`}>
                <p className="font-display text-body-lg"><span className="font-figure text-body-sm text-mark">{label}</span> {name}</p>
                <dl className="grid grid-cols-2 gap-xs text-body-sm">
                  <div className="flex flex-wrap items-baseline gap-3xs">
                    <dt>Record</dt><dd className="font-figure tabular">{expected}</dd>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-3xs">
                    <dt>Counted</dt><dd className="font-figure tabular">{counted}</dd>
                  </div>
                </dl>
                {missing && <p className="flex items-center gap-3xs text-body-sm font-semibold text-risk-ink"><span aria-hidden="true" className="size-2 rounded-full bg-risk-fill" />Bottles missing</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function CountScreen() {
  const { state, selectShelf, setCountEntry, saveCount, undoSecondsLeft } = useDemoStore();
  const progress = countProgress(state);
  const shelf = state.shelves.find((row) => row.shelfId === progress.shelfId);
  const saved = progress.status === "saved";
  const sessions = [state.count, ...(state.otherCounts ?? [])];
  const completed = sessions.filter((session) => session.status === "saved");
  const pending = state.shelves.filter((row) => !completed.some((session) => session.shelfId === row.shelfId));
  const next = pending.find((row) => row.placeId === progress.placeId) ?? pending[0];
  const complete = Boolean(shelf && progress.counted === progress.total);
  const rows = (shelf?.slots ?? []).map(({ slotId, label, wineId }) => ({
    slotId,
    label,
    wineId,
    name: wineId ? wineById(wineId)?.wineName ?? "Unknown wine" : "Empty slot",
    // The sample rack records one bottle position per assigned slot.
    expected: wineId ? 1 : 0,
    counted: state.count.entries[slotId] ?? null,
  }));
  const differences = rows.filter((row): row is Difference => row.counted !== null && row.counted !== row.expected);
  const { savedAt } = state.count;

  return (
    <section data-testid="count-screen" aria-labelledby="count-heading" className="grid min-w-0 gap-md">
      <h1 id="count-heading" className="font-display text-heading-sm">
        Count <span className="text-mark">{placeLabel(progress.placeId)}, Shelf {shelf?.label ?? "unknown"}</span>
      </h1>

      <label className="grid min-w-0 gap-2xs text-body-sm text-ink-soft">
        {completed.length} of {state.shelves.length} shelves saved
        <select aria-label="Count shelf" value={progress.shelfId} onChange={(event) => selectShelf(event.target.value)}
          className="field-well min-h-11 w-full min-w-0 rounded-pill border px-sm text-body-sm text-ink focus-ring">
          {state.shelves.map((row) => {
            const session = sessions.find((item) => item.shelfId === row.shelfId);
            const status = session?.status === "saved" ? "Saved" : Object.keys(session?.entries ?? {}).length ? "Draft" : "New";
            return <option key={row.shelfId} value={row.shelfId}>{placeLabel(row.placeId)} · Shelf {row.label} · {status}</option>;
          })}
        </select>
      </label>

      {saved && savedAt !== null && (
        <p role="status" className="text-body-sm">
          Saved at <time dateTime={new Date(savedAt).toISOString()} className="font-figure tabular">{timeFormat.format(savedAt).toLowerCase()}</time>
        </p>
      )}

      {(saved || complete || differences.length > 0) && <CountDifferences differences={differences} />}

      {saved ? (
        <div className="grid justify-items-start gap-3xs">
          {next ? (
            <>
              <p className="text-body-sm text-ink-soft">Next up · {placeLabel(next.placeId)}, Shelf {next.label}</p>
              <Button tone="primary" onClick={() => selectShelf(next.shelfId)}>Start the next shelf</Button>
            </>
          ) : <p role="status">All shelves saved.</p>}
        </div>
      ) : (
        <>
          <ul aria-label="Shelf slots" className="grid gap-xs">
            {rows.map(({ slotId, label, name, wineId, expected, counted }) => (
              <li key={slotId} data-testid={`count-slot-${slotId}`} className="card-surface grid min-w-0 gap-xs rounded-card p-sm">
                <div className="flex min-w-0 items-center gap-xs">
                  <WineThumb label={name} wineId={wineId} />
                  <div className="min-w-0">
                    <p className="font-figure text-body-sm text-mark">{label}</p>
                    <h2 className="font-display text-body-lg">{name}</h2>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-xs">
                  <div role="group" aria-label={`Bottles seen in ${label}`} className="flex items-center gap-3xs">
                    <Button aria-label={`Remove a bottle from ${label}`} className="grid place-items-center px-0"
                      disabled={counted === 0} onClick={() => setCountEntry(slotId, Math.max(0, (counted ?? 0) - 1))}>
                      <Minus size={18} aria-hidden="true" />
                    </Button>
                    <input aria-label={`Bottles counted in ${label}`} inputMode="numeric"
                      value={counted ?? ""} placeholder="Not counted"
                      onChange={(event) => {
                        const value = event.target.value;
                        if (value === "") setCountEntry(slotId, null);
                        else if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value))) setCountEntry(slotId, Number(value));
                      }}
                      className="field-well min-h-11 w-24 rounded-pill border px-3xs text-center font-figure text-subheading tabular focus-ring placeholder:text-micro placeholder:tracking-normal placeholder:text-ink-soft" />
                    <Button aria-label={`Add a bottle to ${label}`} className="grid place-items-center px-0"
                      disabled={counted === Number.MAX_SAFE_INTEGER} onClick={() => setCountEntry(slotId, (counted ?? 0) + 1)}>
                      <Plus size={18} aria-hidden="true" />
                    </Button>
                  </div>
                  <Button aria-label={`Same as record for ${label}`} className="px-xs text-body-sm" onClick={() => setCountEntry(slotId, expected)}>
                    Same as record
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <footer className="card-surface sticky z-(--z-sticky) grid gap-3xs rounded-card p-xs"
            style={{ bottom: `calc(var(--chrome-tabbar-total) + var(--chrome-fab) + var(--spacing-xs)${undoSecondsLeft > 0 ? " + var(--spacing-3xl) + var(--spacing-md)" : ""})` }}>
            <div className="flex flex-wrap items-center justify-between gap-xs">
              <p role="status" className="text-body-sm"><span className="font-figure tabular">{progress.counted} of {progress.total}</span> counted</p>
              <Button data-testid="count-save" tone="primary" disabled={!complete}
                aria-describedby={complete ? undefined : "count-save-reason"} onClick={() => saveCount()}>Save count</Button>
            </div>
            {!complete && <p id="count-save-reason" className="text-body-sm text-ink-soft">Count every slot before saving.</p>}
          </footer>
        </>
      )}
    </section>
  );
}
