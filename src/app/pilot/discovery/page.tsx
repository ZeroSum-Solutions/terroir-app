import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { DiscoveryClient } from "./discovery-client";
export const metadata: Metadata={title:"Find the right bottle"};
export default async function DiscoveryPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){const params=await searchParams;const query=new URLSearchParams();for(const key of ["businessId","venueId","tenantId"]){const value=params[key];if(Array.isArray(value))for(const v of value)query.append(key,v);else if(value!==undefined)query.append(key,value);}return <main className={styles.flow}><div className={`${styles.content} ${styles.prose}`}><header className={styles.pageHead}><h1 className="font-serif">Find the right bottle</h1><p>Search the wines in stock and check a bottle is still there before you serve it.</p></header><DiscoveryClient selectionQuery={query.size?`?${query.toString()}`:""}/></div></main>;}
