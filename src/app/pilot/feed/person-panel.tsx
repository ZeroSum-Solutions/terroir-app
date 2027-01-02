"use client";

import type { PersonPanelProps } from "../shell/person-panels";
import { PersonPosts } from "./person-posts";

/** This person's posts. */
export const PersonPanel = ({ memberId, accountId }: PersonPanelProps) => <PersonPosts memberId={memberId} accountId={accountId} />;
