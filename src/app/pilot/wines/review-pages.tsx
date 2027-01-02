"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { guarded } from "@/lib/pilot/guarded-link";
import styles from "../service/pilot-flow.module.css";
import { CARD } from "../setup/setup-api";
import { checkAddress, REVIEW_MERGES } from "./find-address";
import { FindPage } from "./find-page";

/** For moderators: finds the page that they want to check. Everyone can read these pages, so the list is open to all. The server decides who may check one. */
export function ReviewPages() {
  const [text, setText] = useState(""), router = useRouter();
  return (
    <>
      <header className={styles.pageHead}>
        <h1 className="font-serif">Check a page</h1>
        <p>For moderators. Find the wine whose label you have at hand. You can’t check a page that you added.</p>
      </header>
      <div className={`${CARD} grid gap-md text-control`}>
        <FindPage text={text} not={null} onFind={setText} onChoose={({ wineId }) => router.push(checkAddress(wineId))} />
      </div>
      <Link href={REVIEW_MERGES} onClick={guarded(REVIEW_MERGES)} className="mt-md inline-flex min-h-11 items-center text-control font-medium underline underline-offset-2 focus-ring">Pairs of pages that wait</Link>
    </>
  );
}
