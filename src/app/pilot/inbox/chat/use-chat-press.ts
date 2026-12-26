"use client";

import type { MouseEvent } from "react";

import { usePressGuard, useSettledPress } from "../../safety/settled-press";
import type { Outgoing } from "./outbox";

/**
 * For `onClickCapture` around a chat with a place to write. A chat that is read again by itself can put another button under the
 * finger, and so can what becomes of a message on its way. A press on Send must not be lost to a read. It waits only after a press on
 * one of those messages, which may take it off the page: in a short chat Send then moves to where that button was.
 */
export function useChatPress(change: string, entries: Outgoing[]) {
  const settledPress = useSettledPress(`${change} ${entries.map(({ operationKey, refused }) => `${operationKey} ${refused?.code}`)}`);
  const { moved, settledPress: settledSend } = usePressGuard();
  return (event: MouseEvent) => {
    const on = event.target as Element;
    if (on.closest("form")) return settledSend(event);
    settledPress(event);
    if (on.closest("[data-outgoing]")) moved();
  };
}
