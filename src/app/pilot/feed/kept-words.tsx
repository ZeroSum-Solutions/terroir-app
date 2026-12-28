import { PressButton } from "@/components/terroir-ui/press-button";
import { INPUT, useLeaveGuardWithWords } from "../setup/setup-api";

/** A comment that was being written when the post closed or was deleted. */
export function KeptWords({ text, onDone }: { text: string; onDone: () => void }) {
  const held = useLeaveGuardWithWords(true, "Your words are still here. Copy them or remove them, then leave.");
  return (
    <section aria-label="Your words" className="grid justify-items-start gap-sm">
      <label className="grid w-full gap-xs text-control">You can&apos;t comment here any more. Copy your words if you want to keep them.
        <textarea readOnly rows={3} dir="auto" value={text} className={`${INPUT} py-sm`} onFocus={(event) => event.target.select()} />
      </label>
      {held}
      <PressButton onClick={onDone}>Remove them</PressButton>
    </section>
  );
}
