import Link from "next/link";
import type { ReactNode } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { WrittenText } from "@/components/terroir-ui/written-text";
import type { Post } from "@/domains/pilot/feed/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { Photo } from "../media/photo";
import { when } from "../people/follow-words";
import { nameOf, PersonName } from "../people/person-name";
import { producerHref } from "../producers/producer-words";
import { CARD } from "../setup/setup-api";
import { countOf, POST_AUDIENCE_WORDS } from "./feed-words";
import { LikeCount } from "./likes";
import { PostWines } from "./post-wines";

/** How many wines a post names in a list before the rest waits on its own page. */
const FIRST_WINES = 3;

export const postPage = (id: string) => `/pilot/feed/post?id=${id}`;
export const authorName = ({ author }: Pick<Post, "author">) => author.state === "page" ? author.name : nameOf(author);

/** Who wrote it, when, and who can read it. */
function Head({ post }: { post: Post }) {
  const { author } = post;
  return (
    <div className="text-control">
      {author.state !== "page" ? <PersonName person={author} isMe={post.canChange} />
        : <Link href={producerHref(author.pageId)} onClick={guarded(producerHref(author.pageId))} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 wrap-anywhere focus-ring"><bdi>{author.name}</bdi></Link>}
      {author.state === "page" ? <p className="text-ink-soft">Posted by a team member</p> : null}
      <p className="text-ledger text-ink-soft">{when(post.postedAt)}{post.changedAt ? `, changed ${when(post.changedAt)}` : ""}. {POST_AUDIENCE_WORDS[post.audience].told}.</p>
    </div>
  );
}
const Nothing = () => <p className="text-control text-ink-soft">What this post showed isn&apos;t here any more.</p>;
const isBare = ({ text, photos, wines }: Post) => text === null && photos.length === 0 && wines.length === 0;

/** One post in a list: the start of its words, its first photo and wines, and the way to the rest. `children` goes beside that. */
export function PostCard({ post, children }: { post: Post; children?: ReactNode }) {
  const [first, ...others] = post.photos, href = postPage(post.postId);
  return (
    <article aria-label={`Post by ${authorName(post)}`} className={`${CARD} grid gap-md`}>
      <Head post={post} />
      {post.text === null ? null : <p dir="auto" className="line-clamp-6 whitespace-pre-wrap wrap-anywhere">{post.text}</p>}
      {first ? <Photo photo={first} /> : null}
      {others.length > 0 ? <p className="text-control text-ink-soft">{countOf(others.length, "more photo", "more photos")} in the post.</p> : null}
      <PostWines wines={post.wines} most={FIRST_WINES} />
      {isBare(post) ? <Nothing /> : null}
      <div className="flex flex-wrap gap-sm">
        <Link href={href} onClick={guarded(href)} className={SECONDARY_LINK}>Open post ({countOf(post.comments, "comment", "comments")})</Link>
        <LikeCount count={post.likes.count} />
        {children}
      </div>
    </article>
  );
}

/** The whole post, on its own page. */
export function WholePost({ post }: { post: Post }) {
  return (
    <article aria-label={`Post by ${authorName(post)}`} className="grid gap-md">
      <Head post={post} />
      {post.text === null ? null : <WrittenText text={post.text} className="whitespace-pre-wrap wrap-anywhere" />}
      {post.photos.map((photo) => <Photo key={photo.mediaId} photo={photo} />)}
      <PostWines wines={post.wines} />
      {isBare(post) ? <Nothing /> : null}
    </article>
  );
}
