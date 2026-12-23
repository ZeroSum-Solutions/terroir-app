"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { useServiceEditor } from "./use-service-editor";

/** `urgent` is what a recovery button just answered, so it is read instead of the standing explanation.
    `refused` is the bottle whose own entry couldn't be sent, so that entry says it too.
    `unsent` says a choice here was dropped, and names the journal entry (empty for none) it was dropped beside;
    it stops applying once the journal holds a different entry, sent from any window. */
export type ServiceNotice = { message: string; tone: "risk" | "retained"; urgent?: true; refused?: string; unsent?: { after: string } };

/** Recovery buttons for when this device can't save or read entries. Hidden while storage works. */
export function ServiceStorageControls({ editor, storageBlocked, disabled, onNotice }: {
  editor: ReturnType<typeof useServiceEditor>; storageBlocked: boolean; disabled: boolean; onNotice: (notice: ServiceNotice) => void;
}) {
  if (!storageBlocked) return null;
  if (editor.editor.status === "unsaved") return <div className="flex flex-wrap gap-sm">
    {editor.editor.conflict ? null : <PressButton disabled={disabled} onClick={() => {
      const result = editor.retry();
      if (result === "saved") onNotice({ message: "Saved on this device. Not recorded yet.", tone: "retained" });
      else if (result === "unsaved") onNotice({ message: "Still couldn’t save on this device. Storage may be full or changed in another tab.", tone: "risk" });
    }}>Try saving again</PressButton>}
    <PressButton disabled={disabled} onClick={() => {
      const result = editor.reload();
      if (result === "ready") onNotice({ message: "Loaded the entries saved on this device.", tone: "retained" });
      else if (result === "unavailable") onNotice({ message: "The saved entries couldn’t be read just now. What you typed is still here, but it can’t be saved or sent yet. Try loading them again.", tone: "risk", urgent: true });
    }}>{editor.editor.conflict ? "Load the other window’s entries" : "Reload saved entries"}</PressButton>
  </div>;
  if (editor.editor.status === "unavailable") return <div className="flex flex-wrap gap-sm">
    <PressButton disabled={disabled} onClick={() => {
      if (editor.retry() === "saved") onNotice({ message: "Saved entries are back on this device.", tone: "retained" });
      else onNotice({ message: "The saved entries still couldn’t be read, so nothing new can be sent. Try again, or reload the page.", tone: "risk", urgent: true });
    }}>Try again</PressButton>
  </div>;
  return null;
}
