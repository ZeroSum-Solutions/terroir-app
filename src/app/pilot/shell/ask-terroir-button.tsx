"use client";

import { BrandMark } from "@/components/terroir-ui/brand/brand-mark";
import { requestOpenAssistant } from "@/lib/pilot/assistant-events";

/**
 * The shell's Ask Terroir entrance. It lives in the navigation (phone header,
 * desktop sidebar), so it never covers page content. The shared drawer opens
 * on request and returns focus here when it closes.
 */
export function AskTerroirButton({ className }: { className?: string }) {
  return (
    <button
      type="button"
      className={className}
      onClick={() => requestOpenAssistant()}
      aria-haspopup="dialog"
      data-testid="global-ask-trigger"
    >
      <BrandMark />
      <span className="shell-ask-label">Ask<span className="shell-ask-more"> Terroir</span></span>
    </button>
  );
}
