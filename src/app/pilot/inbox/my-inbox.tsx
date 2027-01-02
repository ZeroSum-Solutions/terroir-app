"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useId, useRef } from "react";

import { producerPageIdSchema } from "@/domains/pilot/producers/port";

import { focusIsFree } from "../safety/free-focus";
import { usePressGuard } from "../safety/settled-press";
import { SignedInOnly } from "../safety/signed-in-only";
import { showsUnsent } from "./chat/outgoing-list";
import { ChatList } from "./chat-list";
import { GONE_HREF } from "./gone-message";
import styles from "./inbox.module.css";
import { countWords, pageListHref } from "./inbox-words";
import { keepAgain } from "./signed-in";
import { stops, Stopped } from "./stopped";
import { Unsent } from "./unsent";
import { useCounts } from "./use-counts";
import { useFocusKept } from "./use-focus-kept";
import type { ListView } from "./use-inbox-list";
import { useTabsMoved } from "./use-tabs-moved";

const VIEWS = [
  { view: "chats", label: "Chats", href: "/pilot/inbox", waiting: "with new messages" },
  { view: "requests", label: "Requests", href: "/pilot/inbox?view=requests", waiting: "waiting for you" },
  { view: "notices", label: "Notices", href: "/pilot/inbox?view=notices", waiting: "new" },
] as const;

/** The signed-in person's chats, the requests that wait for their yes or no, the notices of what others did, and what people write to the producers' pages that they run. */
export function MyInbox() {
  return (
    <SignedInOnly why="Sign in to read and answer your messages.">
      {(accountId, check) => <Mine key={accountId} accountId={accountId} check={check} />}
    </SignedInOnly>
  );
}

function Mine({ accountId, check }: { accountId: string; check: number }) {
  // In the address, so that the way back from a chat leads to the list it was opened from.
  const address = useSearchParams(), asked = address.get("view"), pageId = producerPageIdSchema.safeParse(address.get("page")).data;
  const open: ListView = pageId !== undefined ? "page_chats" : asked === "received" ? asked : VIEWS.find(({ view }) => view === asked)?.view ?? "chats";
  const { counts, refused, refresh } = useCounts(accountId, check);
  const { moved, settledPress } = usePressGuard();
  const pages = counts?.pages ?? [], ofPages = useId();
  // A no or a yes here changes what waits in a chat too.
  useEffect(() => keepAgain(), [check]);
  const page = useRef<HTMLDivElement>(null);
  // The tab of a producer goes with the reader's place on the team, also while it has the focus.
  const tabs = useRef<HTMLDivElement>(null);
  const settledTab = useTabsMoved(tabs, moved);
  const { around } = useFocusKept(tabs, "a", () => tabs.current?.querySelector("a")?.focus({ preventScroll: true }));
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
      <div {...around} onClickCapture={settledTab}>
        <nav aria-label="Inbox" className={styles.views}>
          {VIEWS.map(({ view, label, href, waiting }) => (
            <Link key={view} href={href} replace scroll={false} aria-current={view === open ? "page" : undefined} className="focus-ring">
              {label}
              {counts?.[view] ? <span className={styles.count}>{countWords(counts[view])}<span className="sr-only"> {waiting}</span></span> : null}
            </Link>
          ))}
        </nav>
        {pages.length > 0 ? (
          <nav aria-labelledby={ofPages} className={styles.views}>
            <span id={ofPages} className={styles.viewsOf}>Producers you run</span>
            {pages.map(({ pageId: id, name, chats }) => (
              <Link key={id} href={pageListHref(id)} replace scroll={false} aria-current={id === pageId ? "page" : undefined} className="focus-ring">
                <bdi>{name}</bdi>
                {chats > 0 ? <span className={styles.count}>{countWords(chats)}<span className="sr-only"> with new messages</span></span> : null}
              </Link>
            ))}
          </nav>
        ) : null}
      </div>
      {/* That line comes and goes by itself, and moves the list under the finger. */}
      <div ref={page} onClickCapture={settledPress}>
        <Unsent accountId={accountId} onMoved={moved} />
        {pageId !== undefined
          ? <ChatList key={pageId} view="page_chats" pageId={pageId} accountId={accountId} check={check} onAnswered={() => void refresh()} />
          : <ChatList key={open} view={open as Exclude<ListView, "page_chats">} accountId={accountId} check={check} onAnswered={() => void refresh()} />}
        {open !== "received" && open !== "notices" ? <Link href={GONE_HREF} prefetch={false} scroll={false} className={`${styles.gone} focus-ring`}>Report a message that is gone</Link> : null}
      </div>
    </>
  );
}
