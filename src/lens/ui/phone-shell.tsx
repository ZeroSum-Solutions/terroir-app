"use client";

import type { ReactNode } from "react";
import { AskPanel } from "@/lens/features/ask/ask-panel";
import { ShellHeader } from "./shell-header";
import { TabBar } from "./tab-bar";
import { UndoBar } from "./undo-bar";
import { useHydrated } from "./use-hydrated";

const COLUMN = "mx-auto w-full min-[481px]:max-w-[390px]";

/** Header, scroll area, then a fixed stack: undo bar, ask pill (56 px), tab bar (64 px). Wider screens get a centred 390 px column. */
export function PhoneShell({ children }: { children: ReactNode }) {
  const hydrated = useHydrated();
  return (
    <div data-ready={hydrated ? "true" : "false"} className="min-h-dvh bg-canvas text-ink">
      <div className={`${COLUMN} relative flex min-h-dvh flex-col bg-canvas min-[481px]:shadow-[var(--shadow-glass-2)]`}>
        <ShellHeader />
        <main id="main" className="min-w-0 flex-1 px-md pt-md pb-[calc(var(--chrome-tabbar-total)+var(--chrome-fab)+96px)]">{children}</main>
      </div>
      <div className={`${COLUMN} fixed inset-x-0 bottom-0 z-(--z-chrome)`}>
        <UndoBar />
        <div className="ask-floor flex min-h-(--chrome-fab) items-center px-md pb-xs"><AskPanel /></div>
        <TabBar />
      </div>
    </div>
  );
}
