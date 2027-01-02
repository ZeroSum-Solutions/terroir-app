import { WrittenText } from "@/components/terroir-ui/written-text";
import type { Enquiry } from "@/domains/pilot/market/port";

import { AppLink, MARKET } from "./market-parts";
import { dayWords } from "./market-words";

/** What the two sides of a question share. */

/** Everything the reader asked about. */
export const ASKED = `${MARKET}?show=asked`;

/** What the buyer wrote. */
export function Said({ enquiry: { words, askedAt } }: { enquiry: Pick<Enquiry, "words" | "askedAt"> }) {
  return (
    <div className="w-full rounded-r-md border-l-4 border-edge bg-surface px-md py-sm">
      <p className="text-body-sm text-ink-soft">{dayWords(askedAt)}</p>
      {words === null ? null : <WrittenText text={words} className="whitespace-pre-line wrap-anywhere text-body-lg" />}
    </div>
  );
}

export const ChatLink = ({ chatId, primary, about }: { chatId: string; primary?: boolean; /** Tells it from the same link in other rows. */ about?: string }) => (
  <AppLink primary={primary} href={`/pilot/inbox/chat?id=${chatId}`} label={about && `Open the chat, ${about}`}>Open the chat</AppLink>
);

/** What came of a question, for the buyer. The seller's yes opens the chat, and only Inbox knows what was said in it. */
export function ChatOrWait({ chatId, primary, about }: { chatId: string | null; primary?: boolean; about?: string }) {
  if (chatId === null) return <p className="text-control">The seller hasn’t answered yet.</p>;
  return <><p className="text-control">The seller opened a chat with you.</p><ChatLink chatId={chatId} primary={primary} about={about} /></>;
}
