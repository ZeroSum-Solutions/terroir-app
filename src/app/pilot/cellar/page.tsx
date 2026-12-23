import type { Metadata } from "next";
import { isBrokenVenueLink, venueScopeFromParams, type VenueParams } from "@/lib/pilot/venue-params";
import { BrokenVenueLink } from "../broken-venue-link";
import { LiveCellar } from "../red-field/live-cellar";

export const metadata: Metadata = {
  title: "Cellar",
  other: { "design-source": "Stash House: Vintry in motion, m_e8b2445765fc4bb28c4e54a07cd932ea, revision 2" },
};

export default async function CellarPage({ searchParams }: { searchParams: Promise<VenueParams> }) {
  const initialScope = venueScopeFromParams(await searchParams);
  return <main>{isBrokenVenueLink(initialScope) ? <BrokenVenueLink /> : <LiveCellar initialScope={initialScope} />}</main>;
}
