"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { MyMembership } from "@/domains/pilot/people/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { CARD } from "../../setup/setup-api";
import { OK_NOTICE, RISK_NOTICE } from "../form-parts";
import { NOT_READY } from "../people-api";
import { useWhoAgain } from "../use-who-again";
import { readMyData } from "./records-file";

export const STARTED = "The download has started. Check your downloads. On a shared device, delete the file once you have it.";
export const FAILED = "We couldn't read everything, so no file was made. Try again.";
/** How long the browser may take to save the file before it is let go. */
const KEPT_MS = 60_000;

/** Hands the file to the browser. */
function save({ name, text }: { name: string; text: string }, kept: Map<string, ReturnType<typeof setTimeout>>) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  kept.set(url, setTimeout(() => { URL.revokeObjectURL(url); kept.delete(url); }, KEPT_MS));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

type Mine = Awaited<ReturnType<typeof readMyData>>;

/** One file with what this lane holds about the reader, and what they wrote and listed elsewhere here. It is theirs to have also without a profile, and without their agreement. */
export function DownloadRecords({ me, held, onBusy }: { me: MyMembership; /** It is being checked whether they are still here. */ held: boolean; onBusy: (busy: boolean) => void }) {
  /**
   * The last try, with what was read. It is `done` once it is known that they are still here: when someone else is, this part
   * goes, and the file is not for them.
   */
  const [last, setLast] = useState<{ read: Mine | null; done: boolean } | null>(null);
  if (last?.read && !last.done && !held) setLast({ ...last, done: true });
  const busy = last !== null && !last.done;
  const button = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController | null>(null), files = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const askWho = useWhoAgain();
  // The page takes this part away when someone signs in or out. On a return to the tab it only hides it, and the reading goes on.
  useEffect(() => {
    const kept = files.current;
    return () => {
      active.current?.abort();
      for (const [url, timer] of kept) { clearTimeout(timer); URL.revokeObjectURL(url); }
      kept.clear();
    };
  }, []);

  async function download() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLast({ read: null, done: false });
    const read = await readMyData(me.accountId, controller.signal);
    active.current = null;
    askWho(read.ok ? null : read.refused);
    setLast({ read, done: false });
  }

  useEffect(() => { if (last?.done && last.read?.ok) save(last.read, files.current); }, [last]);
  useEffect(() => { onBusy(busy); }, [busy, onBusy]);
  // The button loses the focus while it is busy.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && document.activeElement === document.body) button.current?.focus({ preventScroll: true });
    wasBusy.current = busy;
  }, [busy]);

  const notice = !last?.done || !last.read ? null : last.read.ok ? { ok: true, text: STARTED } : { ok: false, text: last.read.refused.code === NOT_READY ? last.read.refused.message : FAILED };
  const bottles = me.state === "joined" ? `/pilot/collection?tenantId=${me.tenantId}` : null;
  return (
    <section aria-labelledby="my-data" tabIndex={-1} className={`${CARD} grid gap-sm text-control outline-none`}>
      <h2 id="my-data" className="font-serif text-subheading">Get a copy of your data</h2>
      <p>One file with {me.state === "joined"
        ? "your profile, your followers, who you follow and who asked to follow you. It has what you wrote: posts, comments, messages, reviews with their earlier versions, prices, notes from club tastings, your listings, and what you asked sellers with your latest offer. It also has the wines you watch, "
        : "messages you sent, "}your age answers with your country, each time you agreed to the member terms or took that back, and the handle of each profile you closed.</p>
      <p>It doesn&apos;t hold your email address, your bottles{me.state === "joined"
        ? ", requests you sent that still wait, or anything else you did here, such as your photos and clubs. If you can't see a part of something now, such as words a moderator hid in a listing, the file names it as left out."
        : ", or anything else you did here, such as posts, comments, reviews, photos and notes from club tastings. If you wrote such notes, join again to copy or delete them."}</p>
      {notice ? <p role={notice.ok ? "status" : "alert"} className={notice.ok ? OK_NOTICE : RISK_NOTICE}>{notice.text}</p> : null}
      <PressButton ref={button} busy={busy} className="justify-self-start" onClick={() => void download()}>{busy ? "Getting your data…" : "Download my data"}</PressButton>
      {bottles ? <Link href={bottles} onClick={guarded(bottles)} className="inline-flex min-h-11 items-center justify-self-start font-medium underline focus-ring">Download your bottles from your collection</Link> : null}
    </section>
  );
}
