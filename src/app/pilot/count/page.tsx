import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { BrokenVenueLink } from "../broken-venue-link";
import { isBrokenVenueLink, venueScopeFromParams, type VenueParams } from "@/lib/pilot/venue-params";
import { CountAgentExtras } from "./count-agent-extras";
import { CountClient } from "./count-client";
import { VenueAccessProvider } from "../service/venue-access";
export const metadata: Metadata = { title: "Stock count" };
export default async function CountPage({ searchParams }: { searchParams: Promise<VenueParams> }) {
  const initialScope = venueScopeFromParams(await searchParams);
  return <main className={styles.flow}><div className={`${styles.content} ${styles.prose}`}><header className={styles.pageHead}><h1 className="font-serif">Count</h1></header>{isBrokenVenueLink(initialScope) ? <BrokenVenueLink /> : <><VenueAccessProvider><CountClient initialScope={initialScope} /></VenueAccessProvider>{initialScope ? <CountAgentExtras initialScope={initialScope} /> : null}</>}</div></main>;
}
