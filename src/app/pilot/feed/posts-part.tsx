"use client";

import type { ReactNode } from "react";

import type { Post } from "@/domains/pilot/feed/port";
import { ListPart, type ListPartProps } from "./list-part";
import { PostCard } from "./post-card";

/** So few at first that the rest of the page isn't far below. */
const FIRST = 3;

type Props = Omit<ListPartProps<Post>, "title" | "more" | "idOf" | "children" | "first"> & { first?: number; /** What goes beside the link to one post. */ children?: (post: Post) => ReactNode };

/** Posts below something that they are about, such as a wine. */
export function PostsPart({ children, first = FIRST, ...rest }: Props) {
  return <ListPart title="Posts" more="Show more posts" idOf={({ postId }) => postId} first={first} {...rest}>{(post) => <PostCard post={post}>{children?.(post)}</PostCard>}</ListPart>;
}
