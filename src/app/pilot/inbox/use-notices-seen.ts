"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

import { sendInbox } from "./inbox-api";
import type { NoticeRow } from "./notice-words";
import type { Row } from "./use-inbox-list";

/**
 * Tells the server that the notices on the page were seen, as soon as they are on the screen of a tab that is shown. That counts
 * for the older ones too that are not loaded yet, because one mark says how far somebody has seen. The answer is those that were
 * new when they came: they stay marked for as long as this list is open. Does nothing for another list.
 */
export function useNoticesSeen(page: RefObject<HTMLElement | null>, rows: Row[] | null, accountId: string, onSeen: () => void): ReadonlySet<string> {
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const told = useRef("");
  const heard = useRef(onSeen);
  useEffect(() => { heard.current = onSeen; });

  useEffect(() => {
    const added = rows?.filter((row): row is NoticeRow => "noticeId" in row && row.isNew) ?? [];
    if (added.length === 0) return;
    queueMicrotask(() => setFresh((before) => (added.every(({ noticeId }) => before.has(noticeId)) ? before : new Set([...before, ...added.map(({ noticeId }) => noticeId)]))));
    const until = added[0].at;
    // Nothing of the page is shown while the account is checked. The list is read again after that.
    if (document.hidden || page.current?.closest("[inert]") || told.current >= until) return;
    told.current = until;
    void sendInbox({ version: 1, accountId, operationKey: crypto.randomUUID(), command: { kind: "notices_seen", until } }).then((sent) => {
      if (sent.ok) heard.current();
      // Told again with the next read.
      else told.current = "";
    });
  }, [page, rows, accountId]);
  return fresh;
}
