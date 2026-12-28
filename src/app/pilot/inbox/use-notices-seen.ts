"use client";

import { useEffect, useRef, useState } from "react";

import { sendInbox } from "./inbox-api";
import type { NoticeRow } from "./notice-words";
import type { Row } from "./use-inbox-list";

/**
 * Tells the server that the notices on the page were seen, as soon as they are on the screen of a tab that is shown. The answer
 * is those that were new when they came: they stay marked for as long as the page is open. Does nothing for another list.
 */
export function useNoticesSeen(rows: Row[] | null, accountId: string, onSeen: () => void): ReadonlySet<string> {
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const told = useRef("");
  const heard = useRef(onSeen);
  useEffect(() => { heard.current = onSeen; });

  useEffect(() => {
    const added = rows?.filter((row): row is NoticeRow => "noticeId" in row && row.isNew) ?? [];
    if (added.length === 0) return;
    queueMicrotask(() => setFresh((before) => (added.every(({ noticeId }) => before.has(noticeId)) ? before : new Set([...before, ...added.map(({ noticeId }) => noticeId)]))));
    const until = added[0].at;
    if (document.hidden || told.current >= until) return;
    told.current = until;
    void sendInbox({ version: 1, accountId, operationKey: crypto.randomUUID(), command: { kind: "notices_seen", until } }).then((sent) => {
      if (sent.ok) heard.current();
      // Told again with the next read.
      else told.current = "";
    });
  }, [rows, accountId]);
  return fresh;
}
