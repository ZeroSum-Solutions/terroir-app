"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { collectionWorkspaceSchema, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { MARKET_REFUSALS } from "@/domains/pilot/market/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { guarded } from "@/lib/pilot/guarded-link";
import { recheckAccount } from "@/lib/pilot/page-account";
import { readFetch } from "@/lib/pilot/read-fetch";

import { choiceTails, vintageWords } from "../collection/choice-names";
import { Loaded } from "./market-answers";
import { NOT_THEIRS, type Refused } from "./market-api";
import { AppLink, COLLECTION, MARKET } from "./market-parts";
import { SignedInOnly } from "./signed-in-only";

/** Where somebody picks which of their own sealed bottles to list. */
export const CHOOSE = `${MARKET}?show=choose`;

type Bottle = CollectionWorkspace["bottles"][number];
const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load your bottles. Check the connection, then try again." };
const SIGNED_OUT: Refused = { ok: false, code: "SETUP_AUTH_REQUIRED", words: MARKET_REFUSALS.SETUP_AUTH_REQUIRED.message };
const NO_COLLECTION: Refused = { ok: false, code: "refused", words: "This account has no collection of its own, so there is no bottle to list." };

/** The person's sealed bottles, from their own collection. It throws only when `signal` stops it. */
async function loadSealed(accountId: string, signal: AbortSignal): Promise<Bottle[] | Refused> {
  try {
    const response = await readFetch("/api/pilot/collection", { cache: "no-store", signal });
    if (response.status === 401) return SIGNED_OUT;
    if (response.status === 403) return NO_COLLECTION;
    const found = response.ok ? collectionWorkspaceSchema.safeParse(await response.json()).data : undefined;
    if (!found) return NOT_READ;
    return found.actorUserId === accountId ? found.bottles.filter(({ status }) => status === "sealed") : NOT_THEIRS;
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}

export function ChooseBottle() {
  return (
    <SignedInOnly why="Sign in to list a bottle from your collection.">
      {(accountId, check) => <Sealed accountId={accountId} check={check} />}
    </SignedInOnly>
  );
}

function Sealed({ accountId, check }: { accountId: string; check: number }) {
  const [body, setBody] = useState<Bottle[] | null>(null);
  const [problem, setProblem] = useState<Refused | null>(null);
  const reading = useRef<AbortController | null>(null);
  const asked = useRef(false);
  const read = useCallback(async () => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    setProblem(null);
    try {
      const found = await loadSealed(accountId, stop.signal);
      if (stop.signal.aborted) return;
      // Asks once more who is signed in when the answer puts that in doubt, and not for ever.
      const isDoubted = !Array.isArray(found) && (found.code === ACCOUNT_CHANGED || found.code === "SETUP_AUTH_REQUIRED");
      if (isDoubted && !asked.current) recheckAccount();
      asked.current = isDoubted;
      if (Array.isArray(found)) return setBody(found);
      if (found.code !== "unknown") setBody(null);
      setProblem(found);
    } catch {
      // Stopped by a newer read, or because the page is gone.
    }
  }, [accountId]);
  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read(); });
    return () => {
      left = true;
      reading.current?.abort();
    };
  }, [read, check]);

  return (
    <Loaded of={{ body, problem, read }} elsewhere={<AppLink href={MARKET}>See all listings</AppLink>}>
      {(bottles) => (bottles.length === 0 ? (
        <div className="grid justify-items-start gap-md">
          <p className="text-body-lg">You have no sealed bottle in your collection. Add one there first.</p>
          <AppLink primary href={COLLECTION}>Go to your collection</AppLink>
        </div>
      ) : <Choices bottles={bottles} />)}
    </Loaded>
  );
}

function Choices({ bottles }: { bottles: Bottle[] }) {
  const about = ({ identity }: Bottle) => `${identity.producer_name}, ${vintageWords(identity)}, ${identity.volume_ml} ml`;
  const tail = choiceTails(bottles.map((bottle) => ({ id: bottle.id, name: `${bottle.identity.wine_name}, ${about(bottle)}` })));
  return (
    <div className="grid gap-md">
      <p className="text-body-lg">Choose the sealed bottle to list. Nothing is listed yet.</p>
      <ul aria-label="Your sealed bottles" className="grid">
        {bottles.map((bottle) => {
          const href = `${MARKET}?bottle=${bottle.id}`;
          return (
            <li key={bottle.id} className="border-t border-rule">
              <Link href={href} onClick={guarded(href)} className="grid min-h-11 gap-2xs py-md focus-ring">
                <span className="wrap-anywhere font-serif text-subheading font-bold underline">{bottle.identity.wine_name}</span>
                <span className="wrap-anywhere text-control">{[about(bottle), tail(bottle.id)].filter(Boolean).join(" · ")}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
