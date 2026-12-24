import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { CollectionClient } from "./collection-client";
export const metadata: Metadata = { title: "Personal collection" };
export default async function CollectionPage({ searchParams }: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) { const params = await searchParams; const selector = new URLSearchParams(); for (const name of ["tenantId", "businessId", "venueId"]) {
    const v = params[name];
    if (Array.isArray(v))
        v.forEach(value => selector.append(name, value));
    else if (typeof v === "string")
        selector.append(name, v);
} return <main className={styles.flow}><div className="mx-auto w-full max-w-(--container-prose)"><CollectionClient selector={selector.size ? `?${selector}` : ""}/></div></main>; }
