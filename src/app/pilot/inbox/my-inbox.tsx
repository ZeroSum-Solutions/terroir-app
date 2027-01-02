"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

import { focusIsFree } from "../safety/free-focus";
import { usePressGuard } from "../safety/settled-press";
import { SignedInOnly } from "../safety/signed-in-only";
import { showsUnsent } from "./chat/outgoing-list";
import { ChatList } from "./chat-list";
import { GONE_HREF } from "./gone-message";
import styles from "./inbox.module.css";
import { countWords } from "./inbox-words";
import { keepAgain } from "./signed-in";
import { stops, Stopped } from "./stopped";
import { Unsent } from "./unsent";
import { useCounts } from "./use-counts";
import type { ListView } from "./use-inbox-list";
import { useTabsMoved } from "./use-tabs-moved";

const VIEWS = [
  { view: "chats", label: "Chats", href: "/pilot/inbox", waiting: "with new messages" },
  { view: "requests", label: "Requests", href: "/pilot/inbox?view=requests", waiting: "waiting for you" },
  { view: "notices", label: "Notices", href: "/pilot/inbox?view=notices", waiting: "new" },
] as const;

/** The signed-in person's chats, the requests that wait for their yes or no, and the notices of what others did. */
export function MyInbox() {
  return (
    <SignedInOnly why="Sign in to read and answer your messages.">
      {(accountId, check) => <Mine key={accountId} accountId={accountId} check={check} />}
    </SignedInOnly>
  );
}

function Mine({ accountId, check }: { accountId: string; check: number }) {
  // In the address, so that the way back from a chat leads to the list it was opened from.
  const asked = useSearchParams().get("view");
  const open: ListView = asked === "received" ? asked : VIEWS.find(({ view }) => view === asked)?.view ?? "chats";
  const { counts, refused, refresh } = useCounts(accountId, check);
  const { moved, settledPress } = usePressGuard();
  const { tabs, settledPress: settledTab } = useTabsMoved(moved);
  // A no or a yes here changes what waits in a chat too.
  useEffect(() => keepAgain(), [check]);
  const page = useRef<HTMLDivElement>(null);
  const before = useRef(open);
  // The link to it goes with the press, so the reader goes on at its heading. The tabs stay.
  useEffect(() => {
    if (before.current !== open && open === "received" && focusIsFree(null)) page.current?.querySelector<HTMLElement>("h2")?.focus();
    before.current = open;
  }, [open]);
  if (refused && stops(refused)) {
    return (
      <div className="grid gap-md">
        <Stopped refused={refused} />
        {showsUnsent(refused) ? <Unsent accountId={accountId} isOff onMoved={moved} /> : null}
      </div>
    );
  }
  return (
    <>
      <nav ref={tabs} onClickCapture={settledTab} aria-label="Inbox" className={styles.views}>
        {VIEWS.map(({ view, label, href, waiting }) => (
          <Link key={view} href={href} replace scroll={false} aria-current={view === open ? "page" : undefined} className="focus-ring">
            {label}
            {counts?.[view] ? <span className={styles.count}>{countWords(counts[view])}<span className="sr-only"> {waiting}</span></span> : null}
          </Link>
        ))}
      </nav>
      {/* That line comes and goes by itself, and moves the list under the finger. */}
      <div ref={page} onClickCapture={settledPress}>
        <Unsent accountId={accountId} onMoved={moved} />
        <ChatList key={open} view={open} accountId={accountId} check={check} onAnswered={() => void refresh()} />
        {open === "chats" || open === "requests" ? <Link href={GONE_HREF} prefetch={false} scroll={false} className={`${styles.gone} focus-ring`}>Report a message that is gone</Link> : null}
      </div>
    </>
  );
}
