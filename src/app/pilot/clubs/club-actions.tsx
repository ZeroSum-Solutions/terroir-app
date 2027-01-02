"use client";

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { isIn, type ClubAccess, type ClubAction, type ClubPlace } from "@/domains/pilot/clubs/port";

import { useSettledPress } from "../safety/settled-press";
import { CommandButton } from "./command-button";
import { BACK_WORDS, CHAT_FIRST, CHAT_GONE, CLOSE_WORDS, LEAVE_WORDS, NEW_INVITE } from "./clubs-words";
import type { ClubsSender } from "./use-clubs-command";

type Way = "leave" | "close";
type Props = {
  clubId: string; place: Exclude<ClubPlace, "none">; can: readonly ClubAction[]; closed: boolean;
  /** Null for a club that a moderator took down. */ access: ClubAccess | null;
  sender: ClubsSender; /** What to say about it, and where the person stands now. */ onDone: (words: string, place: ClubPlace) => void;
  /** What a notice further up says, which can come while a question is open. */ above: string | undefined;
  /** Reads the club again, so that a question speaks of the club as it is. */ onAsk: () => void; /** The buttons that come first. */ children?: ReactNode;
};

/** The ways out of a club beside its other buttons. Each asks first, but for a request, which can be made again. */
export function ClubActions({ clubId, place, can, closed, access, sender, above, onDone, onAsk, children }: Props) {
  const [asked, setSure] = useState<Way | null>(null);
  // The club may have been read again since, and the way out may be gone. Then the question goes for good.
  const sure = asked !== null && can.includes(asked) ? asked : null;
  if (sure !== asked) setSure(null);
  const root = useRef<HTMLDivElement>(null), stayed = useRef<Way | null>(null);
  const settledPress = useSettledPress(`${place} ${can.join()} ${sure}`);
  useEffect(() => {
    const to = sure ? "[data-question]" : stayed.current ? `[data-way="${stayed.current}"]` : null;
    stayed.current = null;
    if (to) root.current?.querySelector<HTMLElement>(to)?.focus();
  }, [sure]);
  // Both answers, and not only the question, so that a small phone doesn't hide one of them behind the tab bar.
  const { problem } = sender, show = useEffectEvent(() => { if (sure) root.current?.scrollIntoView?.({ block: "nearest" }); });
  useEffect(() => { show(); }, [sure]);
  // A notice above it shoves it down again.
  useEffect(() => { if (problem || above) show(); }, [problem, above]);

  const ask = (way: Way, words: string) => <PressButton data-way={way} disabled={sender.busy !== null} onClick={() => { sender.forget(); setSure(way); onAsk(); }}>{words}</PressButton>;
  const words = LEAVE_WORDS[place], leave = { kind: "leave_club", clubId } as const, closing = { kind: "close_club", clubId } as const;
  const left = () => { setSure(null); onDone(words.done, "none"); };
  const back = closed ? "This club is closed. If you leave, you can’t read it or its chat any more."
    : place === "invited" && (access === "public" || access === "request") ? NEW_INVITE
      : `${BACK_WORDS[access ?? "hidden"]}${isIn(place) ? ` ${CHAT_GONE}` : ""}`;
  // Nobody opens the chat of a club that a moderator took down.
  const first = isIn(place) && access !== null ? ` ${CHAT_FIRST}` : "";

  return (
    <div ref={root} onClickCapture={settledPress} className="not-has-[button]:hidden">
      {sure ? (
        <div role="group" aria-label={sure === "leave" ? words.ask : "Close the club?"} className="grid gap-sm">
          <p data-question tabIndex={-1} className="focus-ring">
            {sure === "close" ? `Close the club? ${CLOSE_WORDS[access === null ? "hidden" : "open"]}` : `${words.ask} ${place === "organiser" ? "You won’t run it any more. " : ""}${back}${first}`}
          </p>
          <div className="flex flex-wrap gap-xs">
            {/* First what changes nothing, because it stands where the button was that opened the question. */}
            <PressButton disabled={sender.busy !== null} onClick={() => { stayed.current = sure; setSure(null); sender.forget(); }}>{sure === "leave" ? words.no : "Keep it open"}</PressButton>
            {sure === "leave" ? <CommandButton tone="danger" sender={sender} command={leave} onDone={left}>{words.yes}</CommandButton>
              : <CommandButton tone="danger" sender={sender} command={closing} working="Closing…" onDone={() => { setSure(null); onDone("The club is closed.", place); }}>Close it for good</CommandButton>}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-xs">
          {children}
          {!can.includes("leave") ? null : place === "asked" ? <CommandButton sender={sender} command={leave} onDone={left}>{words.press}</CommandButton> : ask("leave", words.press)}
          {can.includes("close") ? ask("close", "Close the club") : null}
        </div>
      )}
    </div>
  );
}
