"use client";

import type { ComponentProps } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import type { Command, ResultOf } from "./clubs-api";
import type { ClubsSender } from "./use-clubs-command";

/** Sends one command. `onDone` hears its answer. A refusal is the sender's `problem`, which the screen shows once for all its buttons. */
export function CommandButton<C extends Command>({ sender: { send, busy }, command, working = "Saving…", onDone, children, ...button }: {
  sender: ClubsSender; command: C; /** The words while it is on its way. */ working?: string; onDone: (result: ResultOf<C>) => void;
} & Omit<ComponentProps<typeof PressButton>, "busy" | "disabled" | "onClick">) {
  const mine = busy !== null && JSON.stringify(busy) === JSON.stringify(command);
  return (
    <PressButton {...button} busy={mine} disabled={busy !== null} onClick={() => void send(command).then((sent) => { if (sent?.ok) onDone(sent.value); })}>
      {mine ? working : children}
    </PressButton>
  );
}
