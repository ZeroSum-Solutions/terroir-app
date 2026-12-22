"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { useServiceEditor } from "./use-service-editor";

type Notice = { message: string; tone: "risk" | "retained" };

/** Recovery buttons for when this device can't save or read entries. Hidden while storage works. */
export function ServiceStorageControls({ editor, storageBlocked, onNotice }: {
  editor: ReturnType<typeof useServiceEditor>; storageBlocked: boolean; onNotice: (notice: Notice) => void;
}) {
  if (!storageBlocked) return null;
  if (editor.editor.status === "unsaved") return <div className="flex flex-wrap gap-sm">
    <PressButton onClick={() => {
      const result = editor.retry();
      if (result === "saved") onNotice({ message: "Saved on this device. Not recorded yet.", tone: "retained" });
      else if (result === "unsaved") onNotice({ message: "Still couldn’t save on this device. Storage may be full or changed in another tab.", tone: "risk" });
    }}>Try saving again</PressButton>
    <PressButton onClick={() => {
      if (editor.reload() === "ready") onNotice({ message: "Loaded the entries saved on this device.", tone: "retained" });
    }}>Reload saved entries</PressButton>
  </div>;
  if (editor.editor.status === "unavailable") return <div className="flex flex-wrap gap-sm">
    <PressButton onClick={() => {
      if (editor.retry() === "saved") onNotice({ message: "Saved entries are back on this device.", tone: "retained" });
    }}>Try again</PressButton>
  </div>;
  return null;
}
