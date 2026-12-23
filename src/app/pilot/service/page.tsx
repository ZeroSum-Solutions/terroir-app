import styles from "./pilot-flow.module.css";
import type { Metadata } from "next";
import { BrokenVenueLink } from "../broken-venue-link";
import { isBrokenVenueLink, venueScopeFromParams, type VenueParams } from "@/lib/pilot/venue-params";
import { ServiceClient } from "./service-client";
import { VenueAccessProvider } from "./venue-access";
export const metadata: Metadata = { title: "Service" };
export default async function ServicePage({ searchParams }: { searchParams: Promise<VenueParams> }) {
  const initialScope = venueScopeFromParams(await searchParams);
  return <main className={styles.flow}><div className={`${styles.content} ${styles.prose}`}><header className={styles.pageHead}><h1 className="font-serif">Service</h1><p>Find the bottle, then record a pour, waste or close.</p></header>{isBrokenVenueLink(initialScope) ? <BrokenVenueLink /> : <VenueAccessProvider><ServiceClient initialScope={initialScope} /></VenueAccessProvider>}</div></main>;
}
