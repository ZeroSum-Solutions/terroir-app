"use client";

import { useId, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Post } from "@/domains/pilot/feed/port";
import { RISK_NOTICE } from "../people/form-parts";
import { useFocusTrail } from "../people/use-focus-trail";
import { PostCard } from "./post-card";
import { useBehindSheets } from "./use-behind-sheets";
import { useFirstNew, useRows, type ReadPosts } from "./use-rows";
import { asItIs, isQuiet, useReader } from "./use-visitor";

/** So few at first that the rest of the page isn't far below. */
const FIRST = 3;

/**
 * Posts below something they are about, such as a wine, for a visitor too. It takes no room while there are none. Once somebody is
 * in it or was told of a failure, it stays, and then `empty` says that there is nothing to read. `read` stays the same between two draws.
 * `head` goes above the posts, once Terroir has opened them, and stays from then on. Another `turn` reads them again. `first` is how many
 * are there at first. With `isAlwaysThere` it takes its room from the start. `children` gives what goes beside the link to one post, and while a
 * sheet of theirs is open the posts stay as they are.
 */
export function PostsPart({ read, accountId, empty, head = null, turn, first = FIRST, isAlwaysThere = false, children }: {
  read: ReadPosts; accountId: string | null; empty: string; head?: ReactNode; turn?: number; first?: number; isAlwaysThere?: boolean; children?: (post: Post) => ReactNode;
}) {
  const id = useId();
  const { part, show } = useBehindSheets();
  const { shown, refused, readAgain, growing, showMore } = useRows(read, useReader(accountId, turn), { show, about: asItIs });
  const [isOpen, setOpen] = useState(false), [isKept, setKept] = useState(isAlwaysThere), [hasOpened, setHasOpened] = useState(false);
  const all = shown?.rows ?? [], rows = isOpen ? all : all.slice(0, first);
  const list = useFirstNew(rows.length, growing), trail = useFocusTrail();
  const isLost = refused !== null && !isQuiet(refused);
  if (isLost && !isKept) setKept(true);
  if (shown && !hasOpened) setHasOpened(true);
  const top = hasOpened ? head : null;
  if (all.length === 0 && !isKept && top === null) return null;

  function more() {
    if (rows.length === all.length) showMore();
    // Those that are here already need no wait, so the focus goes to the first of them at once.
    flushSync(() => setOpen(true));
    if (rows.length < all.length) (list.current?.children[rows.length] as HTMLElement | undefined)?.focus({ preventScroll: true });
  }
  return (
    <section aria-labelledby={id} tabIndex={-1} {...trail} onFocus={(event) => { trail.onFocus(event); setKept(true); }} className="grid gap-md outline-none">
      <h2 id={id} className="font-serif text-heading-sm font-bold">Posts</h2>
      {top}
      {all.length > 0 || isLost ? null : <p role={shown || refused ? undefined : "status"} className="text-control text-ink-soft">{refused ? refused.message : shown ? empty : "Loading…"}</p>}
      {rows.length > 0 ? (
        <div ref={part}>
          <ul ref={list} tabIndex={-1} aria-labelledby={id} className="grid gap-md outline-none">{rows.map((post) => <li key={post.postId} tabIndex={-1} className="outline-none"><PostCard post={post}>{children?.(post)}</PostCard></li>)}</ul>
        </div>
      ) : null}
      {isLost ? (
        <div className="grid justify-items-start gap-sm">
          <p role="alert" className={RISK_NOTICE}>{refused.message}</p>
          <PressButton onClick={readAgain}>Try again</PressButton>
        </div>
      ) : rows.length < all.length || shown?.next ? <PressButton busy={growing} disabled={growing} className="justify-self-start" onClick={more}>{growing ? "Loading…" : "Show more posts"}</PressButton> : null}
    </section>
  );
}
