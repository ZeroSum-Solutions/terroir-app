import Link from "next/link";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { Post } from "@/domains/pilot/feed/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { Photo } from "../media/photo";
import { when } from "../people/follow-words";
import { nameOf, PersonName } from "../people/person-name";
import { CARD } from "../setup/setup-api";
import { countOf, POST_AUDIENCE_WORDS } from "./feed-words";

export const postPage = (id: string) => `/pilot/feed/post?id=${id}`;
export const authorName = ({ author }: Pick<Post, "author">) => author.state === "page" ? author.name : nameOf(author);

/** Who wrote it, when, and who can read it. */
function Head({ post, myId }: { post: Post; myId: string }) {
  const { author } = post;
  return (
    <div className="text-control">
      {author.state === "page" ? <p className="font-medium wrap-anywhere"><bdi>{author.name}</bdi></p>
        : <PersonName person={author} isMe={author.state === "member" && author.memberId === myId} />}
      <p className="text-ledger text-ink-soft">{when(post.postedAt)}{post.changedAt ? `, changed ${when(post.changedAt)}` : ""}. {POST_AUDIENCE_WORDS[post.audience].told}.</p>
    </div>
  );
}
const Nothing = () => <p className="text-control text-ink-soft">The photos of this post were deleted.</p>;
const isBare = ({ text, photos }: Post) => text === null && photos.length === 0;

/** One post in a list: the start of its words, its first photo, and the way to the rest. */
export function PostCard({ post, myId }: { post: Post; myId: string }) {
  const [first, ...others] = post.photos, href = postPage(post.postId);
  return (
    <article aria-label={`Post by ${authorName(post)}`} className={`${CARD} grid gap-md`}>
      <Head post={post} myId={myId} />
      {post.text === null ? null : <p dir="auto" className="line-clamp-6 whitespace-pre-wrap wrap-anywhere">{post.text}</p>}
      {first ? <Photo photo={first} /> : null}
      {others.length > 0 ? <p className="text-control text-ink-soft">{countOf(others.length, "more photo", "more photos")} in the post.</p> : null}
      {isBare(post) ? <Nothing /> : null}
      <Link href={href} onClick={guarded(href)} className={`${SECONDARY_LINK} justify-self-start`}>Open post ({countOf(post.comments, "comment", "comments")})</Link>
    </article>
  );
}

/** The whole post, on its own page. */
export function WholePost({ post, myId }: { post: Post; myId: string }) {
  return (
    <article aria-label={`Post by ${authorName(post)}`} className="grid gap-md">
      <Head post={post} myId={myId} />
      {post.text === null ? null : <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">{post.text}</p>}
      {post.photos.map((photo) => <Photo key={photo.mediaId} photo={photo} />)}
      {isBare(post) ? <Nothing /> : null}
    </article>
  );
}
