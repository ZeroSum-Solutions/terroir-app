import Link from "next/link";

import { guarded } from "@/lib/pilot/guarded-link";
import { RefusedLine, type Refused } from "../people/form-parts";

const JOIN = "/pilot/people/join";
/** Why it wasn't saved, with the way out where there is one. */
export function RefusedWithWay({ refused }: { refused: Refused }) {
  return (
    <>
      <RefusedLine refused={refused} page={location.pathname + location.search} />
      {refused.code === "PEOPLE_NOT_JOINED" ? <Link href={JOIN} onClick={guarded(JOIN)} className="inline-flex min-h-11 items-center text-control font-medium underline focus-ring">Join Terroir</Link> : null}
    </>
  );
}
