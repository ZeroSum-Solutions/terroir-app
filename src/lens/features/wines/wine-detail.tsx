import { motion } from "motion/react";
import { stockAt } from "@/lens/core/compose";
import { whereIs } from "@/lens/core/selectors";
import type { DemoState } from "@/lens/core/types";
import type { VenueWine } from "@/domains/custody/venue-wines";
import { LocationCard } from "@/lens/features/ask/location-card";
import { Button, motionTransition, useReducedMotion } from "@/lens/ui/kit";

/** The last five operations on one wine; with a place, only those at that place. */
export function recentOperations(state: DemoState, wineId: string, placeId?: string) {
  const here = (id: string) => !placeId || id === placeId;
  const bottleIds = new Set(state.venue.bottles.filter(({ bottle, custodyLocationId }) => bottle.wineId === wineId && here(custodyLocationId))
    .map(({ bottle }) => bottle.bottleId));
  const received = state.delivery.lines.some((line) => line.wineId === wineId && here(line.placeId));
  return state.log.filter((operation) => {
    if (operation.kind === "receive") return received && operation.ref === state.delivery.deliveryId;
    return (operation.kind === "open" || operation.kind === "pour") && bottleIds.has(operation.ref);
  }).slice(-5).reverse();
}

type WineDetailProps = {
  id: string;
  state: DemoState;
  wine: VenueWine;
  placeId: string;
  onClose: () => void;
};

export function WineDetail({ id, state, wine, placeId, onClose }: WineDetailProps) {
  const reduced = useReducedMotion();
  const { wineId } = wine.identity;
  const where = whereIs(state, wineId, placeId || undefined);
  const lit = where?.slots.find((slot) => placeId
    ? slot.placeId === placeId
    : where.places.some((place) => place.placeId === slot.placeId));
  const operations = recentOperations(state, wineId, placeId);

  return (
    <motion.section id={id} aria-label={`${wine.identity.wineName} details`}
      initial={reduced ? false : { opacity: 0, gridTemplateRows: "0fr" }}
      animate={{ opacity: 1, gridTemplateRows: "1fr" }}
      transition={motionTransition(reduced)} className="grid">
      <div className="min-h-0 min-w-0 overflow-clip">
        <div className="grid gap-sm p-xs">
          <LocationCard placeId={placeId || undefined} card={{ id: `wine-location-${wineId}`, kind: "location", wineId,
            litSlotId: lit?.slotId ?? null, source: { kind: "stock", at: stockAt(state) } }} />
          <section className="grid gap-xs px-xs">
            <h2 className="font-display text-subheading">Recent activity</h2>
            {operations.length > 0 ? (
              <ul className="grid gap-xs text-body-sm">
                {operations.map((operation) => (
                  <li key={operation.operationId} className="wrap-anywhere border-b border-rule pb-xs last:border-b-0">
                    {operation.summary}{operation.undone ? <span className="text-ink-soft"> · Undone</span> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="text-body-sm text-ink-soft">No recent activity.</p>}
          </section>
          <Button className="justify-self-end" onClick={onClose}>Close details</Button>
        </div>
      </div>
    </motion.section>
  );
}
