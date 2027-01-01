import Link from "next/link";

import { guarded } from "@/lib/pilot/guarded-link";
import { RefusedLine, type Refused } from "../people/form-parts";

export const JOIN = "/pilot/people/join";

/** Why a wine or a vintage wasn't added, and the way to what is missing. `page` is where to come back to after signing in. */
export function RefusedAdd({ refused, page }: { refused: Refused; page: string }) {
  return (
    <>
      <RefusedLine refused={refused} page={page} />
      {refused.code === "PEOPLE_NOT_JOINED" ? <Link href={JOIN} onClick={guarded(JOIN)} className="inline-flex min-h-11 items-center text-control font-medium underline underline-offset-2 focus-ring">Finish joining</Link> : null}
    </>
  );
}
