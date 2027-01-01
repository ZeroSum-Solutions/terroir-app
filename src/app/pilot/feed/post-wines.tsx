import Link from "next/link";

import type { Post } from "@/domains/pilot/feed/port";
import { wineWords } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { wineAddress } from "../wines/wines-api";
import { countOf } from "./feed-words";

/** The wines of a post in its writer's own order, each with the way to its page. With `most`, the first ones and how many more there are. */
export function PostWines({ wines, most = wines.length }: { wines: Post["wines"]; most?: number }) {
  if (wines.length === 0) return null;
  return (
    <div className="text-control">
      <ol aria-label="Wines in this post">
        {wines.slice(0, most).map((wine) => {
          const href = wineAddress(wine);
          return (
            <li key={href}>
              <Link href={href} onClick={guarded(href)} className="inline-flex min-h-11 items-center py-2xs underline underline-offset-4 wrap-anywhere focus-ring"><span dir="auto">{wineWords(wine)}</span></Link>
            </li>
          );
        })}
      </ol>
      {wines.length > most ? <p className="text-ink-soft">{countOf(wines.length - most, "more wine", "more wines")} in the post.</p> : null}
    </div>
  );
}
