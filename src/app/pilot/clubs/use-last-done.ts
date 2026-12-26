"use client";

import { useEffect, useRef, useState } from "react";

/**
 * What the person did last on a page, to say it where they go on. `check` is the visit and `shows` what the page was read from,
 * another object after every read. Both count from when the answer came, not from the press: the page may have been read in between.
 */
export function useLastDone<Done extends object>(check: unknown, shows: unknown) {
  const [last, setLast] = useState<(Done & { check: unknown; shows: unknown }) | null>(null), now = useRef({ check, shows });
  useEffect(() => { now.current = { check, shows }; }, [check, shows]);
  return {
    last, /** The page hasn't been checked again since. After that the words may be untrue. */ isFresh: last !== null && last.check === check,
    /** The page still shows how it was before. */ isOld: last !== null && last.shows === shows,
    done: (what: Done) => setLast({ ...what, ...now.current }), drop: () => setLast(null),
  };
}
