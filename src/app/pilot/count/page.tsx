import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { CountAgentExtras } from "./count-agent-extras";
import { CountClient } from "./count-client";
import { VenueAccessProvider } from "../service/venue-access";
export const metadata: Metadata = { title: "Stock count" };
export default async function CountPage({ searchParams }: { searchParams: Promise<{ businessId?: string | string[]; venueId?: string | string[] }> }) {
  const params = await searchParams;
  const initialScope = typeof params.businessId === "string" && params.businessId.length > 0
    && typeof params.venueId === "string" && params.venueId.length > 0
    ? { businessId: params.businessId, venueId: params.venueId } : undefined;
  return <main className={styles.flow}><div className={`${styles.content} ${styles.prose}`}><header className={styles.pageHead}><h1 className="font-serif">Stock count</h1><p>Count what is on the shelf, check any differences, then record the count.</p></header><VenueAccessProvider><CountClient initialScope={initialScope} /></VenueAccessProvider>{initialScope ? <CountAgentExtras initialScope={initialScope} /> : null}</div></main>;
}
