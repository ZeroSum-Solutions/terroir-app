"use client";

import { Sparkles } from "lucide-react";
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
      <Sparkles size={18} strokeWidth={2} aria-hidden="true" />
      <span className="lit-rack-ask-label">Ask Terroir</span>
    </button>
  );
}
