import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { ChooseBottle } from "./choose-bottle";
import { ListBottle } from "./list-bottle";
import { Browse, MyListings } from "./market-lists";
import { MarketTabs } from "./market-tabs";
import { MyQuestions } from "./questions";

export const metadata: Metadata = { title: "Market" };

/** `bottle` lists one of the reader's own bottles, `show=choose` lets them pick it, `show=mine` shows what they listed and `show=asked` what they asked, and `wine` or `seller` narrows what everyone listed. */
export default async function MarketPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const asked = await searchParams;
  const { bottle, show, wine, seller } = Object.fromEntries(Object.entries(asked).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}><h1 className="font-serif">{bottle || show === "choose" ? "List a bottle" : "Market"}</h1></header>
        {bottle ? <ListBottle bottleId={bottle} /> : show === "choose" ? <ChooseBottle /> : show === "mine" ? <><MarketTabs current="mine" /><MyListings /></>
          : show === "asked" ? <><MarketTabs current="asked" /><MyQuestions /></>
          : <><MarketTabs current={wine || seller ? null : "all"} /><Browse wineId={wine} sellerId={seller} /></>}
      </div>
    </main>
  );
}
