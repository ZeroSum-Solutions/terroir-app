"use client";

import { useState } from "react";

/** Words typed and not sent, each kept with the chat they were typed in. Held only in memory. */
export type Drafts = Readonly<{ text: string; others: ReadonlyMap<string, string> }>;
const EMPTY: Drafts = { text: "", others: new Map() };
/** Where words wait that belong to a chat not started yet. */
const UNSTARTED = "";
/** A question that must not wait to be sent again, and the chat it was asked in: null for one that would have started its own. */
export type Gone = Readonly<{ chat: string | null; words: string }>;

/** Changes the chat the message box belongs to. `gone` leave the words of their own chat only: the same words can be a new question in another. */
export function moved({ text, others }: Drafts, from: string | null, to: string | null, gone: readonly Gone[] = []): Drafts {
  const keep = (key: string, words: string) => (gone.some((item) => (item.chat ?? UNSTARTED) === key && item.words === words.trim()) ? "" : words);
  // From one chat not started yet to the next, there is nothing the words would belong to more.
  const next = new Map([...others].map(([key, words]) => [key, keep(key, words)])), left = keep(from ?? UNSTARTED, text);
  if (from === to) return { text: left, others: next };
  if (left.trim()) next.set(from ?? UNSTARTED, left);
  const waiting = next.get(to ?? UNSTARTED) ?? "";
  next.delete(to ?? UNSTARTED);
  return { text: waiting, others: next };
}

/**
 * Words that were kept, put back with what was typed since. The box is `chat`'s. It takes the kept words only before a chat
 * is started and while it is empty; those of a started chat wait until it is opened, when it can tell which were asked.
 */
export function joined({ text, others }: Drafts, chat: string | null, kept: Drafts): Drafts {
  const all = new Map([...kept.others, ...others]);
  if (chat === null) return { text: text.trim() ? text : kept.text, others: all };
  if (kept.text.trim() && !all.has(UNSTARTED)) all.set(UNSTARTED, kept.text);
  return { text, others: all };
}

/** The message box, and what was typed in the chats that are not on screen. */
export function useDrafts() {
  const [drafts, setDrafts] = useState<Drafts>(EMPTY);
  const change = (next: (text: string) => string) => setDrafts((current) => ({ ...current, text: next(current.text) }));
  return {
    draft: drafts.text,
    all: drafts,
    setDraft: (text: string) => change(() => text),
    /** Puts words in the box unless something else is there. */
    fill: (words: string) => change((text) => (text.trim() ? text : words)),
    /** `from` is the chat the box belongs to until now. */
    move: (from: string | null, to: string | null, gone: readonly Gone[] = []) => setDrafts((current) => moved(current, from, to, gone)),
    /** Takes questions out while the box stays with its chat, so none of them is asked twice. */
    clear: (box: string | null, gone: readonly Gone[]) => setDrafts((current) => moved(current, box, box, gone)),
    /** The chat is gone. Words in the box were never sent, so they stay for the person to use or remove; the ones that waited for it don't come back. */
    drop: (id: string) => setDrafts((current) => ({ ...current, others: new Map([...current.others].filter(([key]) => key !== id)) })),
    join: (chat: string | null, words: Drafts) => setDrafts((current) => joined(current, chat, words)),
    reset: () => setDrafts(EMPTY),
  };
}
