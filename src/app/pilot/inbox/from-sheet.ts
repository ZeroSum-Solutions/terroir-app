import type { MouseEvent } from "react";
import { flushSync } from "react-dom";

import { guarded } from "@/lib/pilot/guarded-link";

/** Another tab goes there, and this one stays as it is. */
const opensElsewhere = (event: MouseEvent) => event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/** For a link in a sheet. The sheet closes before the page is asked if it may be left: what the page says then stands below it. */
export function guardedFromSheet(href: string, close: () => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (!opensElsewhere(event)) flushSync(close);
    guarded(href)(event);
  };
}
