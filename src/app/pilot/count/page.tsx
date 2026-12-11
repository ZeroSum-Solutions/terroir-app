import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { CountClient } from "./count-client";
export const metadata: Metadata = { title: "Stock count" };
export default async function CountPage({ searchParams }: { searchParams: Promise<{ businessId?: string | string[]; venueId?: string | string[] }> }) {
  const params = await searchParams;
  const initialScope = typeof params.businessId === "string" && typeof params.venueId === "string"
    ? { businessId: params.businessId, venueId: params.venueId } : undefined;
  return <main className={styles.flow}><div className={`${styles.content} ${styles.prose}`}><header className={styles.pageHead}><h1 className="font-serif">Stock count</h1><p>Check sealed bottles and remaining wine against a saved stock snapshot.</p></header><CountClient initialScope={initialScope} /></div></main>;
}
