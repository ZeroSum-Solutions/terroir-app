"use client";

import { useState } from "react";

import type { AssistantApiErrorKind } from "./assistant-api";
import type { FailedAttempt, ThreadNotice } from "./turn-attempt";

export type AlertBanner = { kind: AssistantApiErrorKind; message: string };

/** What is said above the thread: what went wrong, what there is to know, and what Retry would do about it. */
export function useThreadMessages(first: ThreadNotice | null) {
  const [alert, setAlert] = useState<AlertBanner | null>(null);
  const [notice, setNotice] = useState<ThreadNotice | null>(first);
  const [failedAttempt, setFailedAttempt] = useState<FailedAttempt | null>(null);
  // Whether the person typed since it failed. A starter button can fail while other words wait in the box.
  const [edited, setEdited] = useState(false);
  function clearMessages() {
    setAlert(null);
    setNotice(null);
    setFailedAttempt(null);
    setEdited(false);
  }
  return { alert, setAlert, notice, setNotice, failedAttempt, setFailedAttempt, edited, setEdited, clearMessages };
}
