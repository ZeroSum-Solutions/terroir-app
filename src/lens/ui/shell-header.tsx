"use client";

import Link from "@/lens/navigation";
import { usePathname } from "@/lens/navigation";
import { ConciergeBell, Wine } from "lucide-react";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { VENUE_NAME } from "@/lens/core/fixtures";
import { LensBead } from "./photo";
import { SampleBadge } from "./sample-badge";
import { ShellMenu } from "./shell-menu";

const MODES = [
  { id: "service", href: "/", label: "Service mode", Icon: ConciergeBell },
  { id: "collector", href: "/collector", label: "Collector mode", Icon: Wine },
] as const;

/** 56 px header: mark, venue name, Sample badge, mode switch, menu. */
export function ShellHeader() {
  const path = usePathname() ?? "/";
  const mode = path.startsWith("/collector") ? "collector" : "service";
  const { state } = useDemoStore();
  const collector = mode === "collector";
  const name = collector ? state.collector.ownerLabel : VENUE_NAME;
  return (
    <header className="header-frost sticky top-0 z-(--z-chrome) flex h-(--chrome-header) items-center gap-xs px-xs">
      <Link href={collector ? "/collector" : "/"} className="flex min-w-0 min-h-11 min-w-11 items-center gap-3xs rounded-md focus-ring" aria-label={`${name}, ${collector ? "Home" : "Today"}`}>
        <LensBead className="size-7" />
        <span className="truncate font-display text-body tracking-tight text-ink max-[359px]:hidden">{name}</span>
      </Link>
      <SampleBadge />
      <div role="group" aria-label="Mode" className="ms-auto inline-flex shrink-0 rounded-pill bg-well p-2xs shadow-[inset_0_1px_3px_rgb(20_22_40/0.12)]">
        {MODES.map(({ id, href, label, Icon }) => (
          <Link key={id} href={href} data-testid={`mode-${id}`} aria-label={label} title={label} aria-current={mode === id ? "true" : undefined}
            className={`flex size-11 items-center justify-center rounded-pill focus-ring-inset ${mode === id ? "tab-on" : "border border-transparent text-ink-soft hover:text-ink"}`}>
            <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
          </Link>
        ))}
      </div>
      <ShellMenu />
    </header>
  );
}
