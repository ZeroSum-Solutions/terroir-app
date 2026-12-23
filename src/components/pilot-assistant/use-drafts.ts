"use client";

import { useState } from "react";

/** Words typed and not sent, each kept with the chat they were typed in. Held only in memory. */
type Drafts = Readonly<{ text: string; others: ReadonlyMap<string, string> }>;
const EMPTY: Drafts = { text: "", others: new Map() };
/** Where words wait that belong to a chat not started yet. */
const UNSTARTED = "";

/** Changes the chat the message box belongs to. `gone` are questions that must not be left in any box. */
function moved({ text, others }: Drafts, from: string | null, to: string | null, gone: readonly string[]): Drafts {
  const keep = (words: string) => (gone.includes(words.trim()) ? "" : words);
  // From one chat not started yet to the next, there is nothing the words would belong to more.
  const next = new Map([...others].map(([key, words]) => [key, keep(words)])), left = keep(text);
  if (from === to) return { text: left, others: next };
  if (left.trim()) next.set(from ?? UNSTARTED, left);
  const waiting = next.get(to ?? UNSTARTED) ?? "";
  next.delete(to ?? UNSTARTED);
  return { text: waiting, others: next };
}

/** The message box, and what was typed in the chats that are not on screen. */
export function useDrafts() {
  const [drafts, setDrafts] = useState<Drafts>(EMPTY);
  const change = (next: (text: string) => string) => setDrafts((current) => ({ ...current, text: next(current.text) }));
  return {
    draft: drafts.text,
    setDraft: (text: string) => change(() => text),
    /** Puts words in the box unless something else is there. */
    fill: (words: string) => change((text) => (text.trim() ? text : words)),
    /** Takes questions out of the box, so none of them is asked twice. */
    clear: (gone: readonly string[]) => change((text) => (gone.includes(text.trim()) ? "" : text)),
    move: (from: string | null, to: string | null, gone: readonly string[] = []) => setDrafts((current) => moved(current, from, to, gone)),
    /** The chat is gone. Words in the box stay there; the ones that waited for it don't come back. */
    drop: (id: string) => setDrafts((current) => ({ ...current, others: new Map([...current.others].filter(([key]) => key !== id)) })),
    reset: () => setDrafts(EMPTY),
  };
}
