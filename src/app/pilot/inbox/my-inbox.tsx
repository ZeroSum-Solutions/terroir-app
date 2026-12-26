"use client";

import { SignedInOnly } from "../safety/signed-in-only";
import { ChatList } from "./chat-list";

/** The signed-in person's chats. */
export function MyInbox() {
  return (
    <SignedInOnly why="Sign in to read and answer your messages.">
      {(accountId, check) => <ChatList key={accountId} accountId={accountId} check={check} />}
    </SignedInOnly>
  );
}
