"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { Post } from "@/domains/pilot/feed/port";
import { FailedRead } from "../people/failed-read";
import { focusIsFree } from "../people/use-focus-trail";
import { Composer } from "./composer";
import { readLatest } from "./feed-api";
import {
  countFeedFilters,
  FEED_FILTER_MIN_POSTS,
  FeedFilters,
  indexFeedPosts,
  matchesFeedContent,
  matchFeedSearch,
  type FeedContentFilter,
} from "./feed-filters";
import { FeedFrame, type Kit } from "./feed-frame";
import { FollowedPages } from "./followed-pages";
import { PostCard } from "./post-card";
import { useFeedCommand } from "./use-feed-command";
import { useRows, type ReadPosts } from "./use-rows";
import { asItIs, isQuiet, useAgeFirst, useReader } from "./use-visitor";
import { POST_LISTS, WhichPosts, type PostList } from "./which-posts";

const PAGE = "/pilot/feed";

/** Everything the reader may see, newest first. A member also gets a form for a new post, and can read only what they follow. */
export function FeedClient() {
  return (
    <FeedFrame page={PAGE} why="read what is shared with members, and to share something yourself." visitor={(accountId, card) => <VisitorFeed accountId={accountId} card={card} />}>
      {(kit) => <MemberFeed kit={kit} />}
    </FeedFrame>
  );
}

function MemberFeed({ kit }: { kit: Kit }) {
  const { me } = kit, sender = useFeedCommand(me.accountId, kit);
  const [which, setWhich] = useState<PostList>("latest"), [turn, setTurn] = useState(0);
  return (
    <>
      {/* What somebody wrote themselves isn't among what they follow. */}
      <Composer kit={kit} sender={sender} where={which === "latest" ? "in the list below" : `under “${POST_LISTS.latest.label}”`} onPosted={() => { setWhich("latest"); setTurn((value) => value + 1); }} />
      <WhichPosts value={which} onChange={setWhich} />
      <MemberPosts key={which} which={which} me={me} turn={turn} />
    </>
  );
}

/** One of the two lists. With a new `me` or `turn` all of it is read again. */
function MemberPosts({ which, me, turn }: { which: PostList; me: Kit["me"]; turn: number }) {
  const { read, title, empty } = POST_LISTS[which];
  // The address doesn't say which of them is chosen, and who comes back finds everything.
  const list = useRows<Post>(read, useMemo(() => ({ accountId: me.accountId, me, turn }), [me, turn]), { kept: which === "latest" ? "posts" : undefined });
  return (
    <>
      {which === "following" ? <FollowedPages accountId={me.accountId} /> : null}
      <PostsNow list={list} title={title} empty={empty} />
    </>
  );
}

/** What is open to everyone. Until Terroir opens posts to visitors, the card is all there is. */
function VisitorFeed({ accountId, card }: { accountId: string | null; card: ReactNode }) {
  const ageFirst = useAgeFirst();
  const read: ReadPosts = useCallback(async (after, signal) => ageFirst(await readLatest(after, signal), signal), [ageFirst]);
  const list = useRows(read, useReader(accountId), { about: asItIs, kept: "posts" });
  return <div className="grid gap-xl">{card}{list.refused && isQuiet(list.refused) ? null : <PostsNow list={list} title={POST_LISTS.latest.title} empty={POST_LISTS.latest.empty} />}</div>;
}

/** The posts that are loaded, with a search in them and a choice of what they hold. */
function PostsNow({ list: { shown, refused, readAgain, growing, showMore }, title, empty }: { list: ReturnType<typeof useRows<Post>>; title: string; empty: string }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FeedContentFilter>("all");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const filterHadFocus = useRef(false);
  const beforeGrow = useRef<number | null>(null);

  const allPosts = useMemo(() => shown?.rows ?? [], [shown]);
  const indexed = useMemo(() => indexFeedPosts(allPosts), [allPosts]);
  const searchMatched = useMemo(() => matchFeedSearch(indexed, query), [indexed, query]);
  const counts = useMemo(() => countFeedFilters(searchMatched), [searchMatched]);
  const visiblePosts = useMemo(
    () => searchMatched.filter(({ post }) => matchesFeedContent(post, filter)).map(({ post }) => post),
    [searchMatched, filter],
  );
  const hasFilters = query !== "" || filter !== "all";
  const showFilters = shown !== null && (allPosts.length >= FEED_FILTER_MIN_POSTS || hasFilters);
  const showWineFilter = filter === "wines" || allPosts.some((post) => post.wines.length > 0);
  const emptyFilteredMessage = shown?.next
    ? "No loaded post matches these filters. Show earlier posts to check older ones, or clear filters."
    : "No loaded post matches these filters.";
  const liveStatus = !hasFilters || shown === null ? ""
    : visiblePosts.length === 0 ? emptyFilteredMessage
    : `Showing ${visiblePosts.length} of ${allPosts.length} loaded ${allPosts.length === 1 ? "post" : "posts"}`;

  const wasShowingFilters = useRef(showFilters);

  useEffect(() => {
    const collapsed = wasShowingFilters.current && !showFilters;
    wasShowingFilters.current = showFilters;
    if (restoreFocus.current) {
      restoreFocus.current = false;
      filterHadFocus.current = false;
      (searchRef.current ?? headingRef.current)?.focus();
    } else if (collapsed) {
      const shouldRestore = filterHadFocus.current;
      filterHadFocus.current = false;
      if (shouldRestore && focusIsFree()) headingRef.current?.focus();
    }
  }, [showFilters, hasFilters, query]);

  useEffect(() => {
    if (growing) {
      beforeGrow.current ??= visiblePosts.length;
      return;
    }
    if (beforeGrow.current === null) return;
    const previous = beforeGrow.current;
    beforeGrow.current = null;
    if (!focusIsFree()) return;
    if (visiblePosts.length > previous) {
      const first = listRef.current?.children[previous];
      (first instanceof HTMLElement ? first : listRef.current)?.focus({ preventScroll: true });
    } else if (hasFilters && shown?.next) {
      moreRef.current?.focus({ preventScroll: true });
    } else {
      (listRef.current ?? headingRef.current)?.focus({ preventScroll: true });
    }
  }, [growing, visiblePosts.length, hasFilters, shown?.next]);

  function clearSearch() {
    restoreFocus.current = true;
    setQuery("");
  }

  function clearFilters() {
    restoreFocus.current = true;
    setQuery("");
    setFilter("all");
  }

  return (
    <section aria-labelledby="feed-latest" className="grid gap-md">
      <h2 id="feed-latest" ref={headingRef} tabIndex={-1} className="w-fit font-serif text-subheading focus-ring">{title}</h2>
      {refused ? <FailedRead refused={refused} page={PAGE} onRetry={readAgain} /> : null}
      {showFilters ? (
        <div
          onFocusCapture={() => { filterHadFocus.current = true; }}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) filterHadFocus.current = false;
          }}
        >
          <FeedFilters
            searchRef={searchRef}
            query={query}
            onQuery={setQuery}
            onClearQuery={clearSearch}
            filter={filter}
            onFilter={setFilter}
            counts={counts}
            showWineFilter={showWineFilter}
            hasFilters={hasFilters}
            hasMatches={visiblePosts.length > 0}
            onClearFilters={clearFilters}
          />
        </div>
      ) : null}
      {/* Kept mounted outside conditional filters so screen readers announce the first filter and zero-result transitions. */}
      <p aria-live="polite" aria-atomic="true" className={liveStatus && visiblePosts.length > 0 ? "text-body-sm text-ink-soft" : "sr-only"}>
        {liveStatus}
      </p>
      {shown === null ? refused ? null : <p role="status" className="text-control text-ink-soft">Loading…</p>
        : allPosts.length === 0 ? <p className="text-control text-ink-soft">{empty}</p>
          : visiblePosts.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface p-md">
              <p className="text-control text-ink-soft">{emptyFilteredMessage}</p>
              <PressButton size="sm" onClick={clearFilters}>Clear filters</PressButton>
            </div>
          ) : <ul ref={listRef} tabIndex={-1} aria-label={title} className="grid gap-md outline-none">{visiblePosts.map((post) => <li key={post.postId} tabIndex={-1} className="outline-none"><PostCard post={post} /></li>)}</ul>}
      {shown?.next ? <PressButton ref={moreRef} busy={growing} disabled={growing} className="justify-self-start" onClick={showMore}>{growing ? "Loading…" : "Show earlier posts"}</PressButton> : null}
    </section>
  );
}
