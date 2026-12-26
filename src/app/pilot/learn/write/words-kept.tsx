"use client";

import { confirmedAccountId } from "@/lib/pilot/page-account";

import { SignIn } from "../learn-parts";
import { draftSlot, wordsLeft } from "./lesson-draft";

/** For a visitor whose own sign-in ended here: the form is gone, and this says whether what they typed is too. */
export function WordsKept({ lessonId }: { lessonId: string | null }) {
  const writer = confirmedAccountId();
  const words = writer === null ? null : wordsLeft(writer, draftSlot(lessonId));
  if (words === null) return null;
  return (
    <div role="alert" className="grid justify-items-start gap-sm text-control">
      <p>You’re signed out. {words === "kept" ? "The lesson you were writing is still in this tab." : "This device couldn’t keep the lesson you were writing, so it is gone."}</p>
      <SignIn />
    </div>
  );
}
