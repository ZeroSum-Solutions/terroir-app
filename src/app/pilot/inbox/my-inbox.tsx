"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { SignedInOnly } from "../safety/signed-in-only";
import { ChatList } from "./chat-list";
import styles from "./inbox.module.css";
import { countWords } from "./inbox-words";
import { stops, Stopped } from "./stopped";
import { Unsent } from "./unsent";
import { useCounts } from "./use-counts";
import type { ListView } from "./use-inbox-list";

const VIEWS = [
  { view: "chats", label: "Chats", href: "/pilot/inbox", waiting: "with new messages" },
  { view: "requests", label: "Requests", href: "/pilot/inbox?view=requests", waiting: "waiting for you" },
] as const;

/** The signed-in person's chats, and the requests that wait for their yes or no. */
export function MyInbox() {
  return (
    <SignedInOnly why="Sign in to read and answer your messages.">
      {(accountId, check) => <Mine key={accountId} accountId={accountId} check={check} />}
    </SignedInOnly>
  );
}

function Mine({ accountId, check }: { accountId: string; check: number }) {
  // In the address, so that the way back from a chat leads to the list it was opened from.
  const open: ListView = useSearchParams().get("view") === "requests" ? "requests" : "chats";
  const { counts, refused, refresh } = useCounts(accountId, check);
  if (refused && stops(refused)) return <Stopped refused={refused} />;
  return (
    <>
      <nav aria-label="Inbox" className={styles.views}>
        {VIEWS.map(({ view, label, href, waiting }) => (
          <Link key={view} href={href} replace scroll={false} aria-current={view === open ? "page" : undefined} className="focus-ring">
            {label}
            {counts?.[view] ? <span className={styles.count}>{countWords(counts[view])}<span className="sr-only"> {waiting}</span></span> : null}
          </Link>
        ))}
      </nav>
      <Unsent accountId={accountId} />
      <ChatList key={open} view={open} accountId={accountId} check={check} onAnswered={() => void refresh()} />
    </>
  );
}
