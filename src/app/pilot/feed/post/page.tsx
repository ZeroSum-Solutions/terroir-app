import type { Metadata } from "next";

import { postIdSchema } from "@/domains/pilot/feed/port";
import styles from "../../service/pilot-flow.module.css";
import { PostClient } from "../post-client";

export const metadata: Metadata = { title: "Post" };

export default async function PostPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await searchParams;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}><h1 className="font-serif">Post</h1></header>
        <PostClient id={postIdSchema.safeParse(id).data ?? null} />
      </div>
    </main>
  );
}
