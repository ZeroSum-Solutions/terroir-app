import { Check } from "lucide-react";

import { chipClass } from "./feed-filters";
import { readFollowing, readLatest } from "./feed-api";

/** The two lists of the feed for a member. Both are newest first. */
export const POST_LISTS = {
  latest: { label: "Everything", title: "Latest posts", read: readLatest, empty: "There is nothing to read yet." },
  following: {
    label: "What you follow", title: "From what you follow", read: readFollowing,
    empty: "There is nothing here yet. Follow people and producers, or watch a wine, and their posts show here.",
  },
} as const;
export type PostList = keyof typeof POST_LISTS;

/** Everything a member may read, or only what they chose to follow. */
export function WhichPosts({ value, onChange }: { value: PostList; onChange: (list: PostList) => void }) {
  return (
    <div role="group" aria-label="Which posts to read" className="flex flex-wrap gap-xs">
      {(Object.keys(POST_LISTS) as PostList[]).map((list) => (
        <button key={list} type="button" aria-pressed={list === value} onClick={() => onChange(list)} className={chipClass(list === value)}>
          {list === value ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
          <span>{POST_LISTS[list].label}</span>
        </button>
      ))}
    </div>
  );
}
