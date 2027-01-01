"use client";

import { useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { RISK_NOTICE, type Refused } from "../people/form-parts";
import { NOT_READY } from "../people/people-api";
import { useFocusTrail } from "../people/use-focus-trail";
import { useSessionRevision } from "../setup/setup-api";
import { PostCard } from "./post-card";
import { closes, useFirstNew, useRows, type ReadPosts } from "./use-rows";

/** How many are there at first, so the rest of the page isn't far below. */
const FIRST = 3;
/** The page around finds out by itself who is here and if the wine is gone, and says so once. And what Terroir hasn't opened yet needs no words. */
const isQuiet = (why: Refused) => closes(why) || why.code === NOT_READY;
const asItIs = (why: Refused | null) => why;

/**
 * Posts below something they are about, such as a wine, for a visitor too. It takes no room while there are none. Once somebody is
 * in it or was told of a failure, it stays, and then `empty` says that there is nothing to read. `read` stays the same between two draws.
 */
export function PostsPart({ read, accountId, empty }: { read: ReadPosts; accountId: string | null; empty: string }) {
  const id = useId(), { checks } = useSessionRevision();
  const { shown, refused, readAgain, growing, showMore } = useRows(read, useMemo(() => ({ accountId, check: checks }), [accountId, checks]), { about: asItIs });
  const [isOpen, setOpen] = useState(false), [isKept, setKept] = useState(false);
  const all = shown?.rows ?? [], rows = isOpen ? all : all.slice(0, FIRST);
  const list = useFirstNew(rows.length, growing), trail = useFocusTrail();
  const isLost = refused !== null && !isQuiet(refused);
  if (isLost && !isKept) setKept(true);
  if (all.length === 0 && !isKept) return null;

  function more() {
    if (rows.length === all.length) showMore();
    // Those that are here already need no wait, so the focus goes to the first of them at once.
    flushSync(() => setOpen(true));
    if (rows.length < all.length) (list.current?.children[rows.length] as HTMLElement | undefined)?.focus({ preventScroll: true });
  }
  return (
    <section aria-labelledby={id} tabIndex={-1} {...trail} onFocus={(event) => { trail.onFocus(event); setKept(true); }} className="grid gap-md outline-none">
      <h2 id={id} className="font-serif text-heading-sm font-bold">Posts</h2>
      {all.length > 0 || isLost ? null : <p role={shown || refused ? undefined : "status"} className="text-control text-ink-soft">{refused ? refused.message : shown ? empty : "Loading…"}</p>}
      {rows.length > 0 ? <ul ref={list} tabIndex={-1} aria-labelledby={id} className="grid gap-md outline-none">{rows.map((post) => <li key={post.postId} tabIndex={-1} className="outline-none"><PostCard post={post} /></li>)}</ul> : null}
      {isLost ? (
        <div className="grid justify-items-start gap-sm">
          <p role="alert" className={RISK_NOTICE}>{refused.message}</p>
          <PressButton onClick={readAgain}>Try again</PressButton>
        </div>
      ) : rows.length < all.length || shown?.next ? <PressButton busy={growing} disabled={growing} className="justify-self-start" onClick={more}>{growing ? "Loading…" : "Show more posts"}</PressButton> : null}
    </section>
  );
}
