import { venuePlacePath, type VenuePlace } from "@/domains/custody/venue-place-contract";
import { refsFor } from "../service-words";

function path(places: readonly VenuePlace[], place: VenuePlace): string {
  try {
    const names = venuePlacePath(places, place.placeId, false).filter(step => step.kind !== "venue").reverse().map(step => step.name);
    return names.length ? names.join(" › ") : place.name;
  } catch { return place.name; }
}
/** Names places by where they sit ("Cellar › Bin A5"), like the Places panel. Equal paths get a short reference. */
export function namePlaces(places: readonly VenuePlace[]): (placeId: string) => string {
  const ref = refsFor(places.map(place => place.placeId)), names = new Map(places.map(place => [place.placeId, path(places, place)]));
  const counts = new Map<string, number>();
  for (const name of names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  return placeId => {
    const name = names.get(placeId);
    return name === undefined ? "an unknown place" : counts.get(name)! > 1 ? `${name} (ref ${ref(placeId)})` : name;
  };
}
