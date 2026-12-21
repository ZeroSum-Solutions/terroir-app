import styles from "./pilot-flow.module.css";
import type { Metadata } from "next";
import { ServiceClient } from "./service-client";
import { ServiceExtras } from "./service-extras";
export const metadata: Metadata = { title: "Service" };
export default async function ServicePage({ searchParams }: { searchParams: Promise<{ businessId?: string | string[]; venueId?: string | string[] }> }) {
  const params = await searchParams;
  const initialScope = typeof params.businessId === "string" && typeof params.venueId === "string"
    ? { businessId: params.businessId, venueId: params.venueId } : undefined;
  return <main className={styles.flow}><div className={styles.content}><header className={styles.pageHead}><h1 className="font-serif">Service</h1><p>Find the bottle. Record each pour, waste or close.</p></header><ServiceClient initialScope={initialScope} /><ServiceExtras initialScope={initialScope} /></div></main>;
}
